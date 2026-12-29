import { SESSION_COOKIES, sessionKind } from '../common/cookie.util';
import { Inject, Logger, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import Redis from 'ioredis';
import {
  isNetworkKillSwitchEnabled,
  resolveNetworkTokenFamily,
} from '../public-platform/network-tenant.guards';

export const DISASTER_NS = '/disaster';

/**
 * Isolated Socket.IO namespace for the Disaster Response context (G2 §7).
 *
 * The commercial gateway in app.gateway.ts (default namespace `/**`) and the
 * public `/network` namespace are never modified: adding disaster channels
 * there would be a core change.
 *
 * Connections must present a network-family token. A passenger can only join
 * their own room, a provider only its provider room, org staff only their org
 * room, and an admin the admin room — so a citizen never receives another
 * citizen's incident payloads.
 */
@WebSocketGateway({ namespace: DISASTER_NS })
export class DisasterResponseGateway implements OnGatewayConnection {
  private readonly logger = new Logger(DisasterResponseGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly jwt: JwtService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const enabled = await isNetworkKillSwitchEnabled(this.redis);
      if (!enabled) {
        client.disconnect(true);
        return;
      }

      const token = this.extractToken(client);
      if (!token) {
        client.disconnect(true);
        return;
      }

      const payload: any = await this.jwt.verifyAsync(token);
      const family = resolveNetworkTokenFamily(payload);
      const userId = payload?.sub || payload?.id;

      switch (family) {
        case 'PASSENGER':
          if (userId) await client.join(`disaster:user:${userId}`);
          break;
        case 'NETWORK_PROVIDER': {
          const providerId = payload?.providerId || payload?.sub;
          if (providerId) await client.join(`disaster:provider:${providerId}`);
          break;
        }
        case 'NETWORK_ORG_STAFF':
          if (payload?.orgId) await client.join(`disaster:org:${payload.orgId}`);
          break;
        case 'ADMIN':
          await client.join('disaster:admin');
          break;
        default:
          client.disconnect(true);
          return;
      }

      await client.join(`disaster:user:${userId || 'anonymous'}`);
    } catch (err) {
      this.logger.debug(`Disaster socket rejected: ${String(err)}`);
      client.disconnect(true);
    }
  }

  private extractToken(client: Socket): string | undefined {
    const auth = client.handshake?.auth as any;
    if (auth && typeof auth.token === 'string') return auth.token;

    const header = client.handshake?.headers?.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice(7).trim();
    }

    const cookie = client.handshake?.headers?.cookie;
    if (typeof cookie === 'string') {
      const kind = sessionKind(client.handshake);
      // On the admin site the staff session decides, whatever other GOZIPP cookies the browser holds.
      const names = kind === 'admin'
        ? [SESSION_COOKIES.admin.access]
        : ['network_access_token', 'network_provider_token', SESSION_COOKIES.app.access];
      for (const part of cookie.split(';')) {
        const [name, ...rest] = part.trim().split('=');
        if (names.includes(name)) {
          return rest.join('=');
        }
      }
    }
    return undefined;
  }

  /** Fire-and-forget emit; a missing socket server must never fail a business call. */
  emit(room: string, event: string, payload: unknown): void {
    try {
      this.server?.to(room).emit(event, payload);
    } catch (err) {
      this.logger.debug(`Disaster emit failed (${event}): ${String(err)}`);
    }
  }

  emitMany(rooms: string[], event: string, payload: unknown): void {
    for (const room of rooms) this.emit(room, event, payload);
  }
}
