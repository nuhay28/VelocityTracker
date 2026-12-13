import { useState } from 'react';
import { Bluetooth, BluetoothConnected, CheckCircle2, Loader2, Radio, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { BleChallengeResponse, Bus } from '../../types/transit';

interface BlePairingModalProps {
  bus: Bus;
  onPaired: (beaconId: string, rssi: number) => void;
  onClose: () => void;
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice(options: {
      filters?: Array<{ services?: string[]; namePrefix?: string }>;
      optionalServices?: string[];
      acceptAllDevices?: boolean;
    }): Promise<{
      id: string;
      name?: string;
      gatt?: {
        connect(): Promise<{
          getPrimaryService(uuid: string): Promise<{
            getCharacteristic(uuid: string): Promise<{
              readValue(): Promise<DataView>;
              writeValue(data: BufferSource): Promise<void>;
            }>;
          }>;
        }>;
      };
    }>;
  };
}

const SERVICE_UUID = '0000vt01-0000-1000-8000-00805f9b34fb';
const CHAR_INFO_UUID = '0000vt02-0000-1000-8000-00805f9b34fb';
const CHAR_NONCE_UUID = '0000vt03-0000-1000-8000-00805f9b34fb';
const CHAR_SIG_UUID = '0000vt04-0000-1000-8000-00805f9b34fb';

export function BlePairingModal({ bus, onPaired, onClose }: BlePairingModalProps) {
  const [step, setStep] = useState<'idle' | 'challenge' | 'gatt' | 'verifying' | 'done'>('idle');
  const [challenge, setChallenge] = useState<BleChallengeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [simRssi, setSimRssi] = useState(-62);

  const webBluetoothAvailable =
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator &&
    Boolean((navigator as NavigatorWithBluetooth).bluetooth);

  const handleRealWebBluetooth = async () => {
    setError(null);
    setStep('challenge');
    try {
      const ch = await api.requestBleChallenge(bus.id);
      setChallenge(ch);
      setStep('gatt');

      const nav = navigator as NavigatorWithBluetooth;
      if (!nav.bluetooth) {
        throw new Error('Web Bluetooth is not supported in this browser.');
      }

      const device = await nav.bluetooth.requestDevice({
        filters: [{ services: [ch.serviceUuid || SERVICE_UUID] }],
        optionalServices: [SERVICE_UUID],
      });

      const server = await device.gatt?.connect();
      if (!server) throw new Error('Failed to connect to vehicle GATT beacon.');

      const service = await server.getPrimaryService(ch.serviceUuid || SERVICE_UUID);
      const infoChar = await service.getCharacteristic(CHAR_INFO_UUID);
      const infoBuf = await infoChar.readValue();
      const infoText = new TextDecoder().decode(infoBuf.buffer);
      const infoJson = JSON.parse(infoText) as { beaconId?: string };

      const nonceChar = await service.getCharacteristic(CHAR_NONCE_UUID);
      await nonceChar.writeValue(new TextEncoder().encode(ch.nonce));

      let signature: string | undefined;
      try {
        const sigChar = await service.getCharacteristic(CHAR_SIG_UUID);
        const sigBuf = await sigChar.readValue();
        signature = new TextDecoder().decode(sigBuf.buffer);
      } catch {
        signature = undefined;
      }

      setStep('verifying');
      const beaconId = infoJson.beaconId || ch.expectedBeaconId || device.id;
      await api.pairBleBeacon({
        busId: bus.id,
        challengeId: ch.challengeId,
        beaconId,
        rssi: -60,
        signature,
      });
      setStep('done');
      onPaired(beaconId, -60);
    } catch (err) {
      setStep('idle');
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Bluetooth pairing cancelled or failed.',
      );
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
              <span className="font-mono-tabular text-[11px] text-[#5C6472]">0000vt01…34fb</span>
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
              <button
                type="button"
                disabled={!webBluetoothAvailable || step !== 'idle'}
                onClick={() => void handleRealWebBluetooth()}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#111318] hover:bg-[#2B313B] disabled:opacity-50 px-4 py-3 text-xs font-bold text-white transition-colors"
              >
                {step === 'gatt' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Connecting GATT Beacon…
                  </>
                ) : (
                  <>
                    <BluetoothConnected className="h-4 w-4 text-[#F5B800]" />
                    {webBluetoothAvailable
                      ? 'Scan Physical Bus Beacon (Web Bluetooth)'
                      : 'Web Bluetooth Unavailable on This Browser'}
                  </>
                )}
              </button>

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
