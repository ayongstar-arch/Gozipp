
import { EventEmitter } from 'events';
import { io, Socket } from 'socket.io-client';
import { SOCKET_URL, IS_PRODUCTION, USE_REAL_SOCKET } from '../constants';
import { refreshSession } from './api';

export interface ISocketService {
  on(event: string, listener: (...args: any[]) => void): this;
  once(event: string, listener: (...args: any[]) => void): this;
  off(event: string, listener: (...args: any[]) => void): this;
  emit(event: string, ...args: any[]): boolean;
  removeAllListeners(event?: string): this;
  disconnect?(): void;
}

/**
 * MOCK SOCKET SERVICE
 * Used for in-browser simulation (Local Development Mode without Backend)
 */
class MockSocketService extends EventEmitter implements ISocketService {
  private channel: BroadcastChannel;

  constructor() {
    super();
    // Use BroadcastChannel to talk between tabs/windows
    this.channel = new BroadcastChannel('mywin_cluster_channel');
    
    // Listen to messages from other tabs
    this.channel.onmessage = (ev) => {
       const { event, args } = ev.data;
       super.emit(event, ...args);
    };
  }

  public on(event: string, listener: (...args: any[]) => void): this {
    super.on(event, listener);
    return this;
  }

  public off(event: string, listener: (...args: any[]) => void): this {
    super.removeListener(event, listener);
    return this;
  }

  public removeAllListeners(event?: string): this {
    super.removeAllListeners(event);
    return this;
  }

  public emit(event: string, ...args: any[]): boolean {
    // Broadcast to OTHER tabs
    setTimeout(() => {
        super.emit(event, ...args); // Emit to self
        this.channel.postMessage({ event, args }); // Emit to others
    }, 50); 
    return true;
  }
}

class NoopSocketService extends EventEmitter implements ISocketService {
  public off(event: string, listener: (...args: any[]) => void): this {
    super.removeListener(event, listener);
    return this;
  }
}

const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
const MAX_QUEUED = 50;
/** Only the latest one matters, so these are never replayed after a reconnect. */
const NOT_QUEUED = new Set(['CHAT_TYPING', 'PASSENGER_LIVE_UPDATE']);

/**
 * REAL SOCKET SERVICE
 * Connects to the NestJS Backend via WebSocket
 *
 * The server drops anything that arrives before it has checked the session, so messages wait here
 * until it answers SESSION_READY. The session cookie is short-lived: AUTH_ERROR renews it.
 */
class RealSocketService extends EventEmitter implements ISocketService {
    private socket: Socket;
    private queue: Array<[string, any[]]> = [];
    private ready = false;
    private retry: ReturnType<typeof setTimeout> | null = null;
    private retryMs = RETRY_MS;
    /** Changes on sign-out, so a renewal that is still running cannot reconnect afterwards. */
    private session = 0;
    /** A renewal just succeeded; a second refusal in a row means waiting, not renewing in a loop. */
    private renewed = false;
    private renewing = false;

    constructor() {
        super();
        
        // Auto-configure transports based on environment
        // In Prod: polling + websocket (better for firewalls/proxies initially)
        // In Local: websocket only (faster dev)
        this.socket = io(SOCKET_URL, {
            transports: IS_PRODUCTION ? ['polling', 'websocket'] : ['websocket'],
            autoConnect: true,
            withCredentials: true,
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: RETRY_MS,
            // Hostinger often uses Nginx reverse proxy, path might need adjustment if default doesn't work,
            // but default '/socket.io/' usually works fine with standard NestJS setup.
        });

        this.socket.on('connect', () => {
            console.log(`[Socket] Connected to Real Backend (${IS_PRODUCTION ? 'PROD' : 'DEV'})`);
            super.emit('connect');
        });

        this.socket.on('connect_error', (err) => {
            console.warn('[Socket] Connection Error:', err.message);
        });

        this.socket.on('disconnect', () => {
            console.log('[Socket] Disconnected');
            this.ready = false;
            super.emit('disconnect');
        });

        // Proxy all incoming events from Server to Local Emitter
        this.socket.onAny((event, ...args) => {
            if (event === 'AUTH_ERROR') return void this.renewAndReconnect();
            if (event === 'SESSION_READY') {
                this.ready = true;
                this.renewed = false;
                this.retryMs = RETRY_MS;
            }
            super.emit(event, ...args);
            if (event === 'SESSION_READY') this.flush();
        });
    }

    public on(event: string, listener: (...args: any[]) => void): this {
      super.on(event, listener);
      return this;
    }
  
    public off(event: string, listener: (...args: any[]) => void): this {
      super.removeListener(event, listener);
      return this;
    }
  
    public removeAllListeners(event?: string): this {
      super.removeAllListeners(event);
      return this;
    }

    public emit(event: string, ...args: any[]): boolean {
        if (this.ready && this.socket.connected) {
            this.socket.emit(event, ...args);
            return true;
        }
        if (!NOT_QUEUED.has(event)) {
            this.queue.push([event, args]);
            if (this.queue.length > MAX_QUEUED) this.queue.shift();
        }
        this.connect();
        return false;
    }

    /** Signing out: nothing of this account is kept or received any more. */
    public disconnect() {
        this.session++;
        if (this.retry) clearTimeout(this.retry);
        this.retry = null;
        this.queue = [];
        this.ready = false;
        this.renewed = false;
        this.socket.disconnect();
    }

    private connect() {
        if (!this.retry && !this.renewing && !this.socket.active) this.socket.connect();
    }

    private flush() {
        const waiting = this.queue;
        this.queue = [];
        for (const [event, args] of waiting) this.socket.emit(event, ...args);
    }

    private async renewAndReconnect() {
        if (this.renewing) return;
        this.renewing = true;
        const session = this.session;
        const result = this.renewed ? 'offline' : await refreshSession();
        this.renewing = false;
        if (session !== this.session) return;
        this.socket.disconnect();
        if (result === 'ok') {
            this.renewed = true;
            return this.connect();
        }
        this.renewed = false;
        // Not signed in. The next message after signing in connects again.
        if (result === 'denied') return void (this.queue = []);
        this.retry ??= setTimeout(() => {
            this.retry = null;
            this.connect();
        }, this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
    }
}

// FACTORY: Choose based on Environment
// If IS_PRODUCTION is true (Auto-detected), we ALWAYS use the Real Socket.
// If Local, we default to Mock for UI testing, UNLESS we explicitly want to connect to local backend (you can toggle this logic).
export const socket: ISocketService = typeof window === 'undefined'
  ? new NoopSocketService()
  : USE_REAL_SOCKET
    ? new RealSocketService()
    : new MockSocketService();
