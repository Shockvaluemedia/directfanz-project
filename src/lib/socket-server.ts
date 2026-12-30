import { Server } from 'socket.io';
import { authenticateSocket, disconnectWhenAccountCloses } from './socket-auth';
import { initializeStreamingWebSocket } from './streaming-websocket';

let io: Server | null = null;

/**
 * Socket.IO for live streams. Direct messages do not go through here: they are
 * saved and checked by /api/messages, and the messages page asks for new ones.
 */
export function initializeSocket(server: any) {
  if (io) return io;

  io = new Server(server, {
    cors: {
      origin:
        process.env.NODE_ENV === 'production'
          ? process.env.NEXTAUTH_URL
          : ['http://localhost:3000', 'http://localhost:3001'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  // Authentication: the real NextAuth session from the handshake cookie.
  io.use(async (socket: any, next) => {
    try {
      const user = await authenticateSocket(socket.handshake);
      if (!user) return next(new Error('Authentication required'));

      socket.userId = user.id;
      socket.username = user.name;
      socket.role = user.role;
      next();
    } catch (error) {
      next(new Error('Authentication failed'));
    }
  });

  io.on('connection', (socket: any) => disconnectWhenAccountCloses(socket, socket.userId));

  initializeStreamingWebSocket(io);

  return io;
}
