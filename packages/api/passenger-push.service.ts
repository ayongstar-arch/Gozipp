import { Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';

const TOKEN_TTL_SECONDS = 60 * 86400;
const keyFor = (passengerId: string) => `passenger:push:tokens:${passengerId}`;

@Injectable()
export class PassengerPushService {
  private readonly logger = new Logger(PassengerPushService.name);
  private redis: Redis;

  constructor() {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
  }

  async addToken(passengerId: string, token: string) {
    await this.redis.sadd(keyFor(passengerId), token);
    await this.redis.expire(keyFor(passengerId), TOKEN_TTL_SECONDS);
  }

  async removeToken(passengerId: string, token: string) {
    await this.redis.srem(keyFor(passengerId), token);
  }

  async tokens(passengerId: string): Promise<string[]> {
    return await this.redis.smembers(keyFor(passengerId));
  }
}