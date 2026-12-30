/** Signing in: the tokens, and what follows a password that was right, the wiki's own or a directory's. */
import { unauthorized } from '@kawaii-wiki/core'
import type { User } from '../db/schema.ts'
import { audit, type StructuredLogger } from '../observability/logging.ts'
import { verifyTotpCode } from '../services/auth.ts'
import type { Services } from '../services/index.ts'
import { isUserActive } from '../services/users.ts'
import { HttpError } from './errors.ts'
import { publicUser } from './representations.ts'

export interface JwtSigner {
  sign(payload: Record<string, unknown>): Promise<string>
  verify(token: string): Promise<unknown>
}

export interface SessionPolicy {
  readonly requireEmailVerification: boolean
  readonly requireTwoFactor: boolean
  readonly tokenTtlSeconds: number
}

const MFA_SETUP_TOKEN_TTL_SECONDS = 10 * 60

export const createSessions = (authPolicy: () => SessionPolicy, logger: StructuredLogger) => {
  const signAuthToken = (jwt: JwtSigner, user: Pick<User, 'id' | 'role'>): Promise<string> => {
    const now = Date.now()
    return jwt.sign({
      sub: user.id,
      role: user.role,
      iatMs: now,
      exp: Math.floor(now / 1000) + authPolicy().tokenTtlSeconds,
    })
  }

  const signMfaSetupToken = (jwt: JwtSigner, user: Pick<User, 'id' | 'role'>): Promise<string> => {
    const now = Date.now()
    return jwt.sign({
      sub: user.id,
      role: user.role,
      mfaSetup: true,
      iatMs: now,
      exp: Math.floor(now / 1000) + MFA_SETUP_TOKEN_TTL_SECONDS,
    })
  }

  return {
    signAuthToken,

    async completePasswordSignIn(
      user: User,
      totpCode: string | undefined,
      { services, jwt, set }: { readonly services: Services; readonly jwt: JwtSigner; readonly set: { status?: number | string } },
      signedIn: () => void,
    ) {
      if (!isUserActive(user)) throw new HttpError(unauthorized('Account is deactivated'))
      const policy = authPolicy()
      if (policy.requireEmailVerification && user.emailVerifiedAt === null) {
        throw new HttpError(unauthorized('Email verification required'))
      }
      if (policy.requireTwoFactor && !user.totpEnabled) {
        audit(logger, 'auth.2fa.enforce', { userId: user.id })
        if (await services.passkeys.hasForUser(user.id)) {
          throw new HttpError(unauthorized('Passkey authentication is required for this account'))
        }
        set.status = 202
        return {
          twoFactorSetupRequired: true as const,
          setupToken: await signMfaSetupToken(jwt, user),
          user: publicUser(user),
        }
      }
      if (user.totpEnabled) {
        let twoFactorOk = false
        if (totpCode) {
          twoFactorOk = Boolean(user.totpSecret && verifyTotpCode(user.totpSecret, totpCode))
          if (!twoFactorOk) {
            twoFactorOk = await services.totp.consumeRecoveryCode(user.id, totpCode)
            if (twoFactorOk) audit(logger, 'auth.totp.recovery_code.use', { userId: user.id })
          }
        }
        if (!twoFactorOk) {
          throw new HttpError(unauthorized('Two-factor code required or invalid'))
        }
      }
      const token = await signAuthToken(jwt, user)
      signedIn()
      return { token, user: publicUser(user) }
    },
  }
}
