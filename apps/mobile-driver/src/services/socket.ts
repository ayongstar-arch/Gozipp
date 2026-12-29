import { EventEmitter } from 'events';
import { io, Socket } from 'socket.io-client';
import { API_BASE_URL, SOCKET_URL } from '../constants';
import { freshAccessToken } from '../lib/session';
import { useAuthStore } from '../stores/authStore';

export interface ISocketService {
  on(event: string, listener: (...args: any[]) => void): this;
  once(event: string, listener: (...args: any[]) => void): this;
  off(event: string, listener: (...args: any[]) => void): this;
  emit(event: string, ...args: any[]): boolean;
  removeAllListeners(event?: string): this;
  disconnect?(): void;
  resync(): void;
}

const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
const MAX_QUEUED = 50;
/** Only the latest position matters, so these are never replayed after a reconnect. */
const NOT_QUEUED = new Set(['DRIVER_LOCATION_UPDATE', 'CHAT_TYPING']);

const accessToken = () => useAuthStore.getState().token || localStorage.getItem('gozipp_access_token');

/**
 * The driver's live connection to the GOZIPP API (NestJS gateway).
 *
 * emit() sends to the server and on() hears the server; nothing is echoed locally. The server
 * drops anything that arrives before it has checked the token, so messages wait here until it
 * answers SESSION_READY. That also carries taps made without signal ("จบงาน") to the next connection.
 */
class DriverSocketService extends EventEmitter implements ISocketService {
  private readonly socket: Socket;
  private queue: Array<[string, any[]]> = [];
  private ready = false;
  private sentToken: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryMs = RETRY_MS;

  constructor() {
    super();
    this.setMaxListeners(50);
    this.socket = io(SOCKET_URL || API_BASE_URL, {
      transports: ['websocket', 'polling'],
      autoConnect: false,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: RETRY_MS,
      // Read at every attempt, so a renewed token is used without rebuilding the socket.
      auth: (cb) => cb({ token: (this.sentToken = accessToken()) }),
    });

    this.socket.on('disconnect', () => {
      this.ready = false;
      super.emit('disconnect');
    });
    this.socket.onAny((event: string, ...args: any[]) => {
      if (event === 'AUTH_ERROR') return void this.renewAndReconnect();
      if (event === 'SESSION_READY') {
        this.ready = true;
        this.retryMs = RETRY_MS;
        super.emit('connect');
      }
      super.emit(event, ...args);
      if (event === 'SESSION_READY') this.flush();
    });

    // Follow sign-in, sign-out and account changes.
    useAuthStore.subscribe((state, prev) => {
      if (state.token === prev.token && state.user?.id === prev.user?.id) return;
      if (!state.token) {
        this.queue = [];
        this.disconnect();
      } else if (!this.socket.connected) {
        this.stopRetry();
        this.connect();
      } else if (prev.user?.id && state.user?.id && prev.user.id !== state.user.id) {
        this.queue = [];
        this.disconnect();
        this.connect();
      }
    });
    this.connect();
  }

  public emit(event: string, ...args: any[]): boolean {
    if (this.ready && this.socket.connected) {
      this.socket.emit(event, ...args);
      return true;
    }
    if (!NOT_QUEUED.has(event)) {
      // One status is enough: an old "online" must not undo a later "offline".
      if (event === 'DRIVER_UPDATE_STATUS') this.queue = this.queue.filter(([name]) => name !== event);
      this.queue.push([event, args]);
      if (this.queue.length > MAX_QUEUED) this.queue.shift();
    }
    this.connect();
    return false;
  }

  public disconnect() {
    this.stopRetry();
    this.ready = false;
    this.socket.disconnect();
  }

  /** Reconnects, which makes the server send the current job again. */
  public resync() {
    if (!this.socket.connected) return; // the connection being made will bring it
    this.disconnect();
    this.connect();
  }

  private stopRetry() {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  private connect() {
    if (this.retry || this.socket.active || !accessToken()) return;
    this.socket.connect();
  }

  private flush() {
    const waiting = this.queue;
    this.queue = [];
    for (const [event, args] of waiting) this.socket.emit(event, ...args);
  }

  /** The access token is short-lived. Renew it, or, if that ends the session, wait for the PIN. */
  private async renewAndReconnect() {
    const refused = this.sentToken;
    const token = await freshAccessToken(refused);
    this.socket.disconnect();
    if (token && token !== refused) return this.connect();
    if (!useAuthStore.getState().token) return;
    this.retry ??= setTimeout(() => {
      this.retry = null;
      this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
  }
}

/** Rendering on the server: listeners only, no connection. */
class NoopSocketService extends EventEmitter implements ISocketService {
  public resync() {}
}

export const socket: ISocketService =
  typeof window === 'undefined' ? new NoopSocketService() : new DriverSocketService();
