import nodemailer from 'nodemailer'
import type { MailEnv } from '../env.ts'
import type { StructuredLogger } from '../observability/logging.ts'

export interface MailMessage {
  readonly to: string
  readonly subject: string
  readonly text: string
}

export type MailSender = (message: MailMessage) => Promise<void>

export interface MailService {
  configured(): boolean
  send(message: MailMessage): Promise<{ sent: boolean }>
  resetPasswordMessage(input: { email: string; siteName: string; resetUrl: string; expiresMinutes: number }): MailMessage
  verifyEmailMessage(input: { email: string; siteName: string; verifyUrl: string; expiresHours: number }): MailMessage
}

export interface MailServiceOptions {
  readonly sender?: MailSender
  /** Language for outgoing mail; the recipient's own choice lives only in their browser. */
  readonly locale?: () => string
  readonly logger?: StructuredLogger
}

interface MailText {
  resetPassword(input: { siteName: string; resetUrl: string; expiresMinutes: number }): Omit<MailMessage, 'to'>
  verifyEmail(input: { email: string; siteName: string; verifyUrl: string; expiresHours: number }): Omit<MailMessage, 'to'>
}

const english: MailText = {
  resetPassword: ({ siteName, resetUrl, expiresMinutes }) => ({
    subject: `${siteName} password reset`,
    text: [
      `A password reset was requested for ${siteName}.`,
      '',
      `Open this link within ${expiresMinutes} minutes to choose a new password:`,
      resetUrl,
      '',
      'If you did not request this, you can ignore this email.',
    ].join('\n'),
  }),
  verifyEmail: ({ email, siteName, verifyUrl, expiresHours }) => ({
    subject: `Verify your ${siteName} email address`,
    text: [
      `Confirm ${email} for ${siteName}.`,
      '',
      `Open this link within ${expiresHours} hours to verify your email address:`,
      verifyUrl,
      '',
      'If you did not create this account, you can ignore this email.',
    ].join('\n'),
  }),
}

const japanese: MailText = {
  resetPassword: ({ siteName, resetUrl, expiresMinutes }) => ({
    subject: `${siteName} のパスワード再設定`,
    text: [
      `${siteName} のパスワード再設定の依頼を受け付けました。`,
      '',
      `${expiresMinutes} 分以内に次のリンクを開いて、新しいパスワードを設定してください。`,
      resetUrl,
      '',
      '心当たりがない場合は、このメールを無視してください。',
    ].join('\n'),
  }),
  verifyEmail: ({ email, siteName, verifyUrl, expiresHours }) => ({
    subject: `${siteName} のメールアドレス確認`,
    text: [
      `${siteName} に登録された ${email} の確認をお願いします。`,
      '',
      `${expiresHours} 時間以内に次のリンクを開くと、確認が完了します。`,
      verifyUrl,
      '',
      'アカウントを作成した覚えがない場合は、このメールを無視してください。',
    ].join('\n'),
  }),
}

const mailTexts: Record<string, MailText> = { en: english, ja: japanese }
const mailText = (locale: string): MailText =>
  mailTexts[locale.toLowerCase().split('-')[0] ?? ''] ?? english

const createSmtpSender = (env: MailEnv): MailSender => {
  const transport = nodemailer.createTransport({
    url: env.smtpUrl!,
    connectionTimeout: env.timeoutMs,
    greetingTimeout: env.timeoutMs,
    socketTimeout: env.timeoutMs,
  })
  return async (message) => {
    await transport.sendMail({ from: env.from, ...message })
  }
}

export const createMailService = (env: MailEnv, options: MailServiceOptions = {}): MailService => {
  const sender = options.sender ?? (env.smtpUrl ? createSmtpSender(env) : null)
  const locale = options.locale ?? (() => 'en')

  return {
    configured() {
      return Boolean(sender)
    },

    async send(message) {
      if (!sender) {
        options.logger?.info({ type: 'mail', event: 'mail.unconfigured', to: message.to })
        return { sent: false }
      }
      try {
        await sender(message)
      } catch (error) {
        options.logger?.warn({ type: 'mail', action: 'send_failed', error: error instanceof Error ? error.message : String(error) })
        throw error
      }
      return { sent: true }
    },

    resetPasswordMessage({ email, ...input }) {
      return { to: email, ...mailText(locale()).resetPassword(input) }
    },

    verifyEmailMessage({ email, ...input }) {
      return { to: email, ...mailText(locale()).verifyEmail({ email, ...input }) }
    },
  }
}
