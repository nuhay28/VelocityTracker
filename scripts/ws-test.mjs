import { io } from 'socket.io-client';

const socket = io('http://localhost:3000');
socket.on('connect', () => {
  socket.emit('subscribe', { routeCode: '56' }, (ack) =>
    console.log('subscribed:', ack.ok, ack.positions?.length, 'buses'),
  );
});
socket.on('bus:position', (p) =>
  console.log(p.plateNumber, p.direction, p.lat.toFixed(5), p.lng.toFixed(5)),
);