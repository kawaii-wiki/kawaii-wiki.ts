export interface PersonalApiKeyRecord {
  readonly id: string
  readonly userId: string
  readonly name: string
  readonly keyHash: string
  /** JSON array of scopes. */
  readonly scopes: string
  readonly expiresAt: number | null
  readonly lastUsedAt: number | null
  readonly revokedAt: number | null
  /** When the current secret was made. */
  readonly issuedAt: number
  readonly createdAt: number
}

export interface PersonalApiKeyRepository {
  /** The keys of one person, or of everyone, oldest first. */
  list(userId?: string): Promise<PersonalApiKeyRecord[]>
  findById(id: string): Promise<PersonalApiKeyRecord | undefined>
  findByHash(keyHash: string): Promise<PersonalApiKeyRecord | undefined>
  insert(key: PersonalApiKeyRecord): Promise<void>
  /** Replace the secret of a key that is neither revoked nor expired. */
  replaceSecret(id: string, keyHash: string, issuedAt: number): Promise<boolean>
  /** Keeps the first time when the key was revoked before. */
  revoke(id: string, revokedAt: number): Promise<void>
  /** Record a use. False when this secret was revoked, replaced or has expired by now. */
  markUsedIfActive(id: string, keyHash: string, usedAt: number): Promise<boolean>
}
