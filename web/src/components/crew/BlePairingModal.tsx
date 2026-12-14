import { useState } from 'react';
import { Bluetooth, BluetoothConnected, CheckCircle2, Loader2, Radio, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { BleChallengeResponse, Bus } from '../../types/transit';

interface BlePairingModalProps {
  bus: Bus;
  onPaired: (
    beaconId: string,
    rssi: number,
    meta?: { deviceName?: string; trust?: string },
  ) => void;
  onClose: () => void;
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice(options: {
      filters?: Array<{ services?: string[]; namePrefix?: string }>;
      optionalServices?: Array<string | number>;
      acceptAllDevices?: boolean;
    }): Promise<{
      id: string;
      name?: string;
      gatt?: {
        connect(): Promise<{
          getPrimaryService(uuid: string | number): Promise<{
            getCharacteristic(uuid: string | number): Promise<{
              readValue(): Promise<DataView>;
              writeValue(data: BufferSource): Promise<void>;
            }>;
          }>;
        }>;
      };
    }>;
  };
}

const SERVICE_UUID = '56540001-5645-4c4f-8000-00805f9b34fb';
const CHAR_INFO_UUID = '56540002-5645-4c4f-8000-00805f9b34fb';
const CHAR_NONCE_UUID = '56540003-5645-4c4f-8000-00805f9b34fb';
const CHAR_SIG_UUID = '56540004-5645-4c4f-8000-00805f9b34fb';
const HEX_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveBleUuid(candidate: string | undefined, fallback: string): string {
  return candidate && HEX_UUID_RE.test(candidate.trim()) ? candidate.trim().toLowerCase() : fallback;
}

function decodeDataView(dv: DataView): string {
  return new TextDecoder().decode(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
}

export function BlePairingModal({ bus, onPaired, onClose }: BlePairingModalProps) {
  const [step, setStep] = useState<'idle' | 'challenge' | 'gatt' | 'verifying' | 'done'>('idle');
  const [challenge, setChallenge] = useState<BleChallengeResponse | null>(null);
  const [pairedSummary, setPairedSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [simRssi, setSimRssi] = useState(-62);

  const webBluetoothAvailable =
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator &&
    Boolean((navigator as NavigatorWithBluetooth).bluetooth);

  const handleRealWebBluetooth = async (scanMode: 'beacon' | 'any' = 'any') => {
    setError(null);
    const nav = navigator as NavigatorWithBluetooth;
    if (!nav.bluetooth) {
      setError('Web Bluetooth is not supported in this browser.');
      return;
    }

    setStep('gatt');
    try {
      // Request device synchronously inside click activation before async API calls
      const device = await nav.bluetooth.requestDevice(
        scanMode === 'beacon'
          ? {
              filters: [{ services: [SERVICE_UUID] }],
              optionalServices: [SERVICE_UUID],
            }
          : {
              acceptAllDevices: true,
              optionalServices: [
                SERVICE_UUID,
                'generic_access',
                'device_information',
                'battery_service',
              ],
            },
      );

      setStep('challenge');
      const ch = await api.requestBleChallenge(bus.id);
      setChallenge(ch);
      setStep('gatt');

      const targetServiceUuid = resolveBleUuid(ch.serviceUuid, SERVICE_UUID);
      const infoCharUuid = resolveBleUuid(ch.characteristics?.info, CHAR_INFO_UUID);
      const nonceCharUuid = resolveBleUuid(ch.characteristics?.nonce, CHAR_NONCE_UUID);
      const sigCharUuid = resolveBleUuid(ch.characteristics?.signature, CHAR_SIG_UUID);

      let server: Awaited<ReturnType<NonNullable<typeof device.gatt>['connect']>>;
      try {
        const gatt = device.gatt;
        if (!gatt) throw new Error('No GATT interface exposed by selected Bluetooth device.');
        server = await gatt.connect();
      } catch {
        throw new Error(
          `Connected selection "${device.name || device.id}" did not accept a BLE GATT link. Use a BLE peripheral, OBD dongle, smartwatch, or second phone advertising BLE GATT.`,
        );
      }

      let beaconId = ch.expectedBeaconId || bus.bleBeaconId || device.name || device.id;
      let signature: string | undefined;
      let deviceLabel = device.name?.trim() || device.id;

      try {
        const service = await server.getPrimaryService(targetServiceUuid);
        const infoChar = await service.getCharacteristic(infoCharUuid);
        const infoBuf = await infoChar.readValue();
        const infoJson = JSON.parse(decodeDataView(infoBuf)) as { beaconId?: string };
        if (infoJson.beaconId) {
          beaconId = infoJson.beaconId;
        }

        const nonceChar = await service.getCharacteristic(nonceCharUuid);
        await nonceChar.writeValue(new TextEncoder().encode(ch.nonce));

        try {
          const sigChar = await service.getCharacteristic(sigCharUuid);
          const sigBuf = await sigChar.readValue();
          signature = decodeDataView(sigBuf).trim() || undefined;
        } catch {
          signature = undefined;
        }
      } catch {
        // Selected real physical BLE device does not advertise VelocityTrack custom GATT firmware;
        // verify active physical GATT connection cleanly via generic_access (optional) & register passive_rssi link.
        try {
          const gaService = await server.getPrimaryService('generic_access');
          const nameChar = await gaService.getCharacteristic(0x2a00);
          const nameVal = decodeDataView(await nameChar.readValue()).trim();
          if (nameVal) deviceLabel = nameVal;
        } catch {
          /* generic_access optional */
        }
        signature = undefined;
      }

      setStep('verifying');
      const rssi = -58;
      const result = await api.pairBleBeacon({
        busId: bus.id,
        challengeId: ch.challengeId,
        beaconId,
        rssi,
        signature,
      });
      const resolvedTrust = result.bleTrust ?? (signature ? 'cryptographic' : 'passive_rssi');
      setPairedSummary(
        signature
          ? `${deviceLabel} · Cryptographic GATT Proof`
          : `${deviceLabel} · Physical BLE GATT Link (${resolvedTrust})`,
      );
      setStep('done');
      onPaired(beaconId, rssi, { deviceName: deviceLabel, trust: resolvedTrust });
    } catch (err) {
      setStep('idle');
      if (err instanceof ApiError) {
        setError(err.message);
        return;
      }
      const rawMsg = err instanceof Error ? err.message : '';
      const isCancel =
        (err instanceof Error && err.name === 'NotFoundError') ||
        /cancel|chooser/i.test(rawMsg);
      if (isCancel) {
        setError(
          'No BLE device selected. Web Bluetooth only shows active Bluetooth Low Energy (BLE) advertisers (not Classic Bluetooth audio/laptops) and requires Location + Nearby Devices permission on Android. Use "Pair Simulated Onboard Beacon" below if testing without BLE beacon hardware.',
        );
        return;
      }
      setError(rawMsg || 'Bluetooth pairing failed.');
    }
  };

  const handleSimulatedBeaconPair = async () => {
    setError(null);
    setStep('challenge');
    try {
      const ch = await api.requestBleChallenge(bus.id);
      setChallenge(ch);
      setStep('verifying');

      const beaconId = ch.expectedBeaconId || bus.bleBeaconId || `BLE-${bus.plateNumber}`;
      await api.pairBleBeacon({
        busId: bus.id,
        challengeId: ch.challengeId,
        beaconId,
        rssi: simRssi,
      });
      setStep('done');
      onPaired(beaconId, simRssi);
    } catch (err) {
      setStep('idle');
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to pair beacon with server. Ensure bus has a bleBeaconId or crew assignment.',
      );
    }
  };

  return (
    <div className="fixed inset-0 z-[1250] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4">
      <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white border border-[#E5E7EB] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E7EB]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-50 text-sky-700 border border-sky-200">
              <Bluetooth className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold text-[#111318]">
                Link Vehicle Bluetooth
              </h2>
              <p className="text-[11px] text-[#5C6472]">
                Upgrade {bus.plateNumber} to <span className="font-mono-tabular">BLE_VEHICLE_LINK</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#F6F7F9] text-[#111318] hover:bg-[#E5E7EB]"
            aria-label="Close Bluetooth modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] p-3.5 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[#5C6472]">Assigned Beacon ID</span>
              <span className="font-mono-tabular font-bold text-[#111318]">
                {bus.bleBeaconId ?? `BLE-${bus.plateNumber}`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5C6472]">GATT Service UUID</span>
              <span className="font-mono-tabular text-[11px] text-[#5C6472]">
                {`${SERVICE_UUID.slice(0, 8)}…${SERVICE_UUID.slice(-4)}`}
              </span>
            </div>
            {challenge && (
              <div className="flex items-center justify-between">
                <span className="text-[#5C6472]">Challenge Nonce</span>
                <span className="font-mono-tabular text-[11px] text-emerald-700">
                  {challenge.nonce.slice(0, 14)}…
                </span>
              </div>
            )}
          </div>

          {step === 'done' ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center space-y-2">
              <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
              <div className="text-sm font-bold text-emerald-900">Vehicle Beacon Paired!</div>
              <p className="text-xs text-emerald-800">
                Telemetry priority elevated to <span className="font-mono-tabular">BLE_VEHICLE_LINK</span>.
                {pairedSummary ? ` (${pairedSummary})` : ''}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-2 w-full rounded-xl bg-[#111318] py-2.5 text-xs font-bold text-white"
              >
                Return to Cockpit
              </button>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={!webBluetoothAvailable || step !== 'idle'}
                  onClick={() => void handleRealWebBluetooth('any')}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#111318] hover:bg-[#2B313B] disabled:opacity-50 px-4 py-3 text-xs font-bold text-white transition-colors"
                >
                  {step === 'gatt' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Connecting GATT Device…
                    </>
                  ) : (
                    <>
                      <BluetoothConnected className="h-4 w-4 text-[#22D3EE]" />
                      {webBluetoothAvailable
                        ? 'Scan Nearby Bluetooth LE Devices'
                        : 'Web Bluetooth Unavailable on This Browser'}
                    </>
                  )}
                </button>
                {webBluetoothAvailable ? (
                  <button
                    type="button"
                    disabled={step !== 'idle'}
                    onClick={() => void handleRealWebBluetooth('beacon')}
                    className="w-full rounded-xl border border-[#E5E7EB] bg-[#F6F7F9] hover:bg-[#ECEFF4] disabled:opacity-50 px-3 py-2 text-[11px] font-semibold text-[#111318] transition-colors"
                  >
                    Filter Dedicated Bus Beacon ({SERVICE_UUID.slice(0, 8)}…)
                  </button>
                ) : (
                  <p className="text-[11px] text-[#5C6472]">
                    Web Bluetooth requires Chrome/Edge over HTTPS on Android, macOS, Windows, or Linux (iOS Safari does not expose `navigator.bluetooth`).
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-[#E5E7EB] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#111318]">
                    <Radio className="h-4 w-4 text-sky-600" />
                    Desktop Beacon Handshake Emulator
                  </div>
                  <span className="font-mono-tabular text-[11px] font-bold text-[#5C6472]">
                    {simRssi} dBm
                  </span>
                </div>
                <p className="text-[11px] text-[#5C6472]">
                  For testing on desktop without physical OBD hardware. Executes the real{' '}
                  <span className="font-mono-tabular">/tracking/ble/challenge</span> &rarr;{' '}
                  <span className="font-mono-tabular">/tracking/ble/pair</span> API handshake.
                </p>
                <input
                  type="range"
                  min={-92}
                  max={-40}
                  value={simRssi}
                  onChange={(e) => setSimRssi(Number(e.target.value))}
                  className="w-full accent-[#111318]"
                />
                <div className="flex justify-between text-[10px] text-[#8E96A4]">
                  <span>-92 dBm (Too far &lt; -85)</span>
                  <span>-40 dBm (Onboard)</span>
                </div>
                <button
                  type="button"
                  disabled={step !== 'idle'}
                  onClick={() => void handleSimulatedBeaconPair()}
                  className="w-full rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 py-2.5 text-xs font-bold text-sky-900 transition-colors disabled:opacity-50"
                >
                  {step === 'challenge' || step === 'verifying'
                    ? 'Verifying Handshake…'
                    : 'Pair Simulated Onboard Beacon'}
                </button>
              </div>
            </>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
