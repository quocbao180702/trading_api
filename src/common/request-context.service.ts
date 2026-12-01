import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';

export type UserRole = 'trader' | 'admin';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  image?: string | null;
}

export interface RequestContextStore {
  requestId: string;
  ipAddress: string;
  userAgent: string;
  user?: AuthenticatedUser;
  sessionToken?: string;
}

const requestAls = new AsyncLocalStorage<RequestContextStore>();

@Injectable()
export class RequestContextService {
  run<T>(store: RequestContextStore, callback: () => T): T {
    return requestAls.run(store, callback);
  }

  get(): RequestContextStore | undefined {
    return requestAls.getStore();
  }

  getRequestId(): string {
    return requestAls.getStore()?.requestId ?? 'system';
  }

  getUser(): AuthenticatedUser | undefined {
    return requestAls.getStore()?.user;
  }

  setAuth(user: AuthenticatedUser, sessionToken?: string): void {
    const store = requestAls.getStore();
    if (store) {
      store.user = user;
      store.sessionToken = sessionToken;
    }
  }
}
