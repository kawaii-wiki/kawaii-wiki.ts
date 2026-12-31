/**
 * Forms: a view of a Base that whoever has its address can fill in, and each answer becomes a row.
 *
 * Someone who may change the Base opens the form, for the people who can see its page or for anyone
 * with a public link. Answers are written with the rights that this person has when the answer comes,
 * so a form stops by itself when they lose them. Whoever fills it in is told what the form asks and
 * nothing else about the Base.
 *
 * Whoever opens a form approves what it shows and takes. A change of the view, of the type of a property
 * that it asks or, on a public form, of the choices of one closes it until someone who may change the
 * Base stands behind it again: none of these may bring values of rows to someone outside.
 *
 * A form can ask about a limited column, and whoever fills it in may write it, as long as the person
 * behind the form can see it.
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  type AppError,
  type BaseProperty,
  type FormAudience,
  type FormConfig,
  type FormField,
  type PermissionPolicy,
  type Principal,
  type PropertyType,
  type Result,
  type SelectOption,
  FORM_LIMITS,
  TITLE_PROPERTY,
  askedFields,
  canAsk,
  conflict,
  err,
  forbidden,
  isFormAudience,
  isPersonalPath,
  notFound,
  ok,
  parseValue,
  rateLimited,
  readViewConfig,
  restrictionsAt,
  unauthorized,
  validationError,
} from '@kawaii-wiki/core'
import type { BaseFlowRepository, BaseFormRecord } from '../repositories/base-flows.ts'
import type { BaseRepository, BaseViewRecord } from '../repositories/bases.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { AssetService } from './assets.ts'
import type { BaseChange, BaseService, OpenBase } from './bases.ts'
import type { IdempotencyService } from './idempotency.ts'
import type { PageAccessService } from './page-access.ts'

/** An answer that comes sooner than a person can write one is from a script, and a page that was open for days is loaded again. */
export const FORM_TICKET = { minimumMs: 2_000, lifetimeMs: 24 * 60 * 60 * 1_000 } as const

/** Why a form that was opened takes no answers now. */
export type FormClosed = 'changed' | 'owner' | 'archived' | 'sharing' | 'restricted' | 'full'

/** What someone who has the Base open is told about one of its forms. */
export interface FormPublication {
  readonly canEdit: boolean
  /** Null: nobody opened it. */
  readonly audience: FormAudience | null
  /** The address. Of a public link only for those who may change the Base. */
  readonly token?: string
  /** `closed`: it takes no answers, for a reason that is for those who may change the Base. */
  readonly closed?: FormClosed | 'closed'
  /** The rest is for those who may change the Base. */
  readonly answers?: number
  readonly maxAnswers?: number
  readonly owner?: string
  /** Why no public link can be made. */
  readonly publicBlocked?: 'site' | 'space' | 'restricted' | 'files'
}

export interface FormQuestion {
  readonly id: string
  readonly type: PropertyType | 'title'
  /** Empty for a title that was given no other name. */
  readonly label: string
  readonly help: string
  readonly required: boolean
  readonly options?: readonly SelectOption[]
  readonly multiple?: boolean
  readonly withTime?: boolean
}

/** All that whoever fills a form in learns. */
export interface FormToFill {
  readonly audience: FormAudience
  readonly title: string
  readonly description: string
  readonly thanks: string
  readonly fields: readonly FormQuestion[]
  /** The page that uploaded files are for. Only for signed-in people, who see that page, and only if a field takes files. */
  readonly uploadPath?: string
  /** Sent back with the answer. */
  readonly ticket: string
}

export interface FormAnswer {
  readonly ticket: string
  readonly values: Readonly<Record<string, unknown>>
  /** A field that people do not see. What fills it in is a script. */
  readonly website?: string
}

export interface TakenAnswer {
  /** The row that was made, for what follows the creation of a page. Not for whoever answered. */
  readonly page?: PageRecord
  readonly owner?: Principal
  readonly baseId?: string
}

export interface BaseFormService {
  publication(principal: Principal | null, viewId: string): Promise<Result<FormPublication, AppError>>
  /** Opens the form, or changes who may answer it and how often. */
  open(principal: Principal | null, viewId: string, input: { readonly audience: string; readonly maxAnswers?: number }): Promise<Result<FormPublication, AppError>>
  close(principal: Principal | null, viewId: string): Promise<Result<FormPublication, AppError>>
  read(principal: Principal | null, token: string): Promise<Result<FormToFill, AppError>>
  /** `admit` counts an answer that is about to make a row, and says whether the form takes one more now. */
  submit(principal: Principal | null, token: string, answer: FormAnswer, admit?: () => boolean): Promise<Result<TakenAnswer, AppError>>
  /** A view was saved. Whoever saved it stands behind the form from now on, if they could open it themselves. */
  viewSaved(principal: Principal | null, view: BaseViewRecord): Promise<void>
  viewRemoved(viewId: string): Promise<void>
}

export interface BaseFormOptions {
  readonly repository: BaseFlowRepository
  readonly bases: Pick<BaseRepository, 'findView' | 'find'>
  readonly service: () => Pick<BaseService, 'openBase' | 'addRow'>
  readonly access: Pick<PageAccessService, 'canSee'>
  readonly assets: Pick<AssetService, 'findById'>
  /** The person or key with the rights of now. Null once they can no longer sign in. */
  readonly principalOf: (actorId: string) => Promise<Principal | null>
  readonly nameOf: (actorId: string) => Promise<string>
  readonly siteAllowsSharing: () => boolean
  readonly spaceAllowsSharing: (path: string) => Promise<boolean>
  readonly policy: () => Promise<PermissionPolicy>
  readonly idempotency: IdempotencyService
  /** Signs the tickets of forms. */
  readonly secret: string
  readonly onChange?: (change: BaseChange) => void
  readonly warn?: (message: string, error: AppError) => void
  readonly now?: () => number
}

/** Said of a form that does not exist and of one that takes no answers, so that nothing tells them apart. */
const closedForm = (): AppError => notFound('This form is not open')
const fullForm = (): AppError => conflict('This form has had all the answers that it takes')
const notTaken = (): AppError => conflict('This form cannot take the answer; tell whoever made it')

const digest = (...parts: readonly string[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 22)

const viewPiece = (view: BaseViewRecord): string => digest('view', view.config)
const askedPiece = ({ id }: BaseProperty): string => digest('asked', id)
const typePiece = ({ id, type }: BaseProperty): string => digest('type', id, type)

/** What a property that is asked shows to a visitor and turns an answer into. */
const propertyPieces = (property: BaseProperty, audience: FormAudience): string[] => [
  typePiece(property),
  // Those who can see the Base see its choices there anyway.
  ...(audience === 'public' ? (property.config.options ?? []).map((option) => digest('choice', property.id, option.id, option.name)) : []),
]

interface Standing {
  readonly record: BaseFormRecord
  readonly view: BaseViewRecord
  readonly closed?: FormClosed
  /** Set while the form is open. */
  readonly owner?: Principal
  readonly opened?: OpenBase
}

export const createBaseFormService = ({
  repository, bases, service, access, assets, principalOf, nameOf, siteAllowsSharing, spaceAllowsSharing, policy, idempotency, secret,
  onChange = () => undefined, warn = () => undefined, now = Date.now,
}: BaseFormOptions): BaseFormService => {
  const sign = (parts: readonly string[]): string => createHmac('sha256', secret).update(JSON.stringify(['form-ticket', ...parts])).digest('base64url')

  const ticketFor = (viewId: string, principal: Principal | null): string => {
    const issued = String(now())
    const nonce = randomBytes(16).toString('base64url')
    return `${issued}.${nonce}.${sign([viewId, principal?.id ?? '', issued, nonce])}`
  }

  /** The part of a good ticket that no other ticket has. */
  const checkTicket = (ticket: string, viewId: string, principal: Principal | null): Result<string, AppError> => {
    const [issued = '', nonce = '', signature = ''] = ticket.split('.')
    const expected = Buffer.from(sign([viewId, principal?.id ?? '', issued, nonce]))
    const given = Buffer.from(signature)
    const age = now() - Number(issued)
    if (given.length !== expected.length || !timingSafeEqual(given, expected) || !(age <= FORM_TICKET.lifetimeMs)) {
      return err(validationError('This form was open for too long; load it again', 'ticket'))
    }
    if (age < FORM_TICKET.minimumMs) return err(validationError('That was sent too soon; wait a moment and send it again', 'ticket'))
    return ok(nonce)
  }

  /** Why a public link cannot lead to a form of this Base. */
  const publicBlock = async (homePath: string): Promise<'site' | 'space' | 'restricted' | null> => {
    if (!siteAllowsSharing()) return 'site'
    if (isPersonalPath(homePath) || !await spaceAllowsSharing(homePath)) return 'space'
    return restrictionsAt(homePath, (await policy()).restrictions).length ? 'restricted' : null
  }

  const configOf = (view: BaseViewRecord, opened: OpenBase): FormConfig =>
    readViewConfig(JSON.parse(view.config), opened.properties).form ?? { fields: [] }

  /** Whether the form asks about a column, or notes who answered in one, that this person cannot see. */
  const asksUnseen = (view: BaseViewRecord, opened: OpenBase): boolean => {
    const form = readViewConfig(JSON.parse(view.config), opened.all).form
    return [...form?.fields.map(({ property }) => property) ?? [], form?.respondent ?? ''].some((id) => opened.limited.has(id))
  }

  /** The view of a form that can be opened: one of the Base's own. */
  const formView = async (viewId: string): Promise<BaseViewRecord | undefined> => {
    const view = await bases.findView(viewId)
    return view && view.type === 'form' && view.pageId === null ? view : undefined
  }

  /** The fields of a form as they are asked now, each with its property. */
  const questionsOf = (config: FormConfig, { properties }: OpenBase, audience: FormAudience): { field: FormField; property: BaseProperty }[] =>
    askedFields(config).flatMap((field) => {
      const property = [TITLE_PROPERTY, ...properties].find(({ id }) => id === field.property)
      return property && canAsk(property, audience) ? [{ field, property }] : []
    })

  /** All that whoever opens a form approves. */
  const piecesOf = (view: BaseViewRecord, opened: OpenBase, audience: FormAudience): string[] => [
    viewPiece(view),
    ...questionsOf(configOf(view, opened), opened, audience).flatMap(({ property }) => [askedPiece(property), ...propertyPieces(property, audience)]),
  ]

  /** Whether an opened form takes answers, asked again for every request. */
  const standingOf = async (record: BaseFormRecord): Promise<Standing | null> => {
    const view = await formView(record.viewId)
    if (!view || view.baseId !== record.baseId) return null
    const approved = new Set(record.approved.split(' '))
    if (!approved.has(viewPiece(view))) return { record, view, closed: 'changed' }
    const owner = await principalOf(record.ownerId)
    const found = owner ? await service().openBase(owner, record.baseId) : null
    if (!owner || !found?.ok) return { record, view, closed: 'owner' }
    const opened = found.value
    if (opened.base.lifecycle !== 'active') return { record, view, closed: 'archived' }
    // A limit on a column that the form asks has to leave it to the person behind the form.
    if (!opened.canEdit || asksUnseen(view, opened)) return { record, view, closed: 'owner' }
    // What was removed since is no longer shown; what was added or became another thing was never approved,
    // also when a form cannot ask what it became.
    const retyped = opened.properties.some((property) => approved.has(askedPiece(property)) && !approved.has(typePiece(property)))
    if (retyped || !piecesOf(view, opened, record.audience).every((piece) => approved.has(piece))) return { record, view, closed: 'changed' }
    if (record.audience === 'public') {
      const blocked = await publicBlock(opened.home.path)
      if (blocked) return { record, view, closed: blocked === 'restricted' ? 'restricted' : 'sharing' }
    }
    return { record, view, owner, opened, ...(record.submissions >= record.maxSubmissions ? { closed: 'full' as const } : {}) }
  }

  /** An open form for someone who wants to answer it. */
  const answerable = async (principal: Principal | null, token: string): Promise<Result<Standing & { readonly owner: Principal; readonly opened: OpenBase }, AppError>> => {
    const record = await repository.findFormByToken(token)
    const standing = record ? await standingOf(record) : null
    if (!standing?.owner || !standing.opened) return err(closedForm())
    if (standing.record.audience === 'members') {
      // People fill forms in. A key has the rights that it was issued with, and a form would widen them.
      if (!principal || principal.id.startsWith('api-key:')) return err(unauthorized('Sign in to fill in this form'))
      if (!await access.canSee(principal, standing.opened.home)) return err(closedForm())
    }
    if (standing.closed === 'full') return err(fullForm())
    return ok({ ...standing, owner: standing.owner, opened: standing.opened })
  }

  const uploadedBy = async (principal: Principal, id: string): Promise<boolean> => {
    const file = await assets.findById(id, principal)
    return file.ok && file.value?.authorId === principal.id
  }

  /** The title and values of an answer, checked. Messages name a field by what the form calls it. */
  const read = async (
    principal: Principal | null, config: FormConfig, opened: OpenBase, audience: FormAudience, given: Readonly<Record<string, unknown>>,
  ): Promise<Result<{ title: string; values: Record<string, unknown> }, AppError>> => {
    const questions = questionsOf(config, opened, audience)
    if (Object.keys(given).some((id) => !questions.some(({ property }) => property.id === id))) {
      return err(validationError('The answer names a field that the form does not have', 'values'))
    }
    const title = typeof given[TITLE_PROPERTY.id] === 'string' ? (given[TITLE_PROPERTY.id] as string).trim() : ''
    if (!title) return err(validationError('This field needs an answer', TITLE_PROPERTY.id))
    if (title.length > FORM_LIMITS.rowTitle) return err(validationError('This answer is too long', TITLE_PROPERTY.id))
    const values: Record<string, unknown> = {}
    for (const { field, property } of questions) {
      if (property.id === TITLE_PROPERTY.id) continue
      const raw = given[property.id]
      if (typeof raw === 'string' && raw.length > FORM_LIMITS.longText) return err(validationError('This answer is too long', property.id))
      const parsed = raw === undefined ? ok(null) : parseValue({ ...property, name: field.label ?? property.name }, raw)
      if (!parsed.ok) return err({ ...parsed.error, field: property.id })
      const value = parsed.value
      const isEmpty = value === null || (Array.isArray(value) && !value.length) || (property.type === 'checkbox' && value === false)
      if (isEmpty) {
        if (field.required) return err(validationError('This field needs an answer', property.id))
        continue
      }
      if (property.type === 'file') {
        for (const id of value as string[]) {
          if (!principal || !await uploadedBy(principal, id)) return err(validationError('Only files that you have uploaded can be sent', property.id))
        }
      }
      values[property.id] = value
    }
    // Who answered is noted by the form and not asked.
    const respondent = opened.properties.find(({ id, type }) => id === config.respondent && type === 'person')
    if (audience === 'members' && respondent && principal) values[respondent.id] = [principal.id]
    return ok({ title, values })
  }

  const publicationOf = async (principal: Principal | null, view: BaseViewRecord, opened: OpenBase): Promise<FormPublication> => {
    const record = await repository.findForm(view.id)
    const standing = record ? await standingOf(record) : null
    const closed = standing?.closed
    if (!opened.canEdit) {
      // A reader is offered the form of the people who can see the page, while it takes answers.
      const members = record?.audience === 'members' && standing?.owner !== undefined && principal !== null
      return {
        canEdit: false,
        audience: record?.audience ?? null,
        ...(members ? { token: record.token } : {}),
        ...(closed ? { closed: closed === 'full' ? 'full' : 'closed' } : {}),
      }
    }
    const hasFiles = questionsOf(configOf(view, opened), opened, 'members').some(({ property }) => property.type === 'file')
    const blocked = await publicBlock(opened.home.path) ?? (hasFiles ? 'files' : null)
    return {
      canEdit: true,
      audience: record?.audience ?? null,
      ...(record ? {
        token: record.token, answers: record.submissions, maxAnswers: record.maxSubmissions, owner: await nameOf(record.ownerId),
      } : {}),
      ...(closed ? { closed } : {}),
      ...(blocked ? { publicBlocked: blocked } : {}),
    }
  }

  /** A form view that this person may see, with its Base as they have it open. */
  const openedView = async (principal: Principal | null, viewId: string): Promise<Result<{ view: BaseViewRecord; opened: OpenBase }, AppError>> => {
    const view = await formView(viewId)
    const found = view ? await service().openBase(principal, view.baseId) : null
    if (!view || !found?.ok) return err(notFound('View not found'))
    return ok({ view, opened: found.value })
  }

  const editedView = async (principal: Principal | null, viewId: string): Promise<Result<{ view: BaseViewRecord; opened: OpenBase }, AppError>> => {
    const found = await openedView(principal, viewId)
    if (found.ok && (!principal || !found.value.opened.canEdit)) return err(forbidden())
    return found
  }

  /** Why this person cannot open the form for this audience, if they cannot. */
  const refusalFor = async (view: BaseViewRecord, opened: OpenBase, audience: FormAudience): Promise<AppError | null> => {
    if (asksUnseen(view, opened)) return forbidden('This form asks about properties that you cannot see; ask whoever manages this space to open it')
    if (audience === 'members') return null
    const blocked = await publicBlock(opened.home.path)
    if (blocked === 'site') return forbidden('Public links are turned off on this site')
    if (blocked === 'space') return forbidden('Public links are turned off in this space')
    if (blocked === 'restricted') return forbidden('A restricted page cannot have a public form')
    return questionsOf(configOf(view, opened), opened, 'members').some(({ property }) => property.type === 'file')
      ? validationError('A public form cannot take files; only signed-in people upload', 'audience')
      : null
  }

  const report = (principal: Principal, opened: OpenBase, action: string, data: Record<string, unknown>): void =>
    onChange({ action, actorId: principal.id, baseId: opened.base.id, home: opened.home.path, data })

  return {
    async publication(principal, viewId) {
      const found = await openedView(principal, viewId)
      return found.ok ? ok(await publicationOf(principal, found.value.view, found.value.opened)) : found
    },

    async open(principal, viewId, input) {
      const found = await editedView(principal, viewId)
      if (!found.ok) return found
      const { view, opened } = found.value
      const { audience } = input
      if (!isFormAudience(audience)) return err(validationError('A form is for signed-in people or for anyone with its link', 'audience'))
      const before = await repository.findForm(viewId)
      const maxAnswers = input.maxAnswers ?? before?.maxSubmissions ?? FORM_LIMITS.answers
      if (!Number.isInteger(maxAnswers) || maxAnswers < 1 || maxAnswers > FORM_LIMITS.mostAnswers) {
        return err(validationError('A form takes 1 to 10,000 answers', 'maxAnswers'))
      }
      const refused = await refusalFor(view, opened, audience)
      if (refused) return err(refused)
      const at = now()
      await repository.saveForm({
        viewId, baseId: view.baseId, audience, ownerId: principal!.id, approved: piecesOf(view, opened, audience).join(' '),
        // Another audience gets another address: the one that was handed out says nothing about who may use it.
        token: before && before.audience === audience ? before.token : randomBytes(24).toString('base64url'),
        submissions: before?.submissions ?? 0, maxSubmissions: maxAnswers, createdAt: before?.createdAt ?? at, updatedAt: at,
      })
      report(principal!, opened, 'base.form.open', { viewId, name: view.name, audience, maxAnswers })
      return ok(await publicationOf(principal, view, opened))
    },

    async close(principal, viewId) {
      const found = await editedView(principal, viewId)
      if (!found.ok) return found
      const { view, opened } = found.value
      if (await repository.findForm(viewId)) {
        await repository.removeForm(viewId)
        report(principal!, opened, 'base.form.close', { viewId, name: view.name })
      }
      return ok(await publicationOf(principal, view, opened))
    },

    async read(principal, token) {
      const found = await answerable(principal, token)
      if (!found.ok) return found
      const { record, view, opened } = found.value
      const config = configOf(view, opened)
      const asked = questionsOf(config, opened, record.audience)
      return ok({
        audience: record.audience,
        ...(asked.some(({ property }) => property.type === 'file') ? { uploadPath: opened.home.path } : {}),
        title: config.title ?? view.name,
        description: config.description ?? '',
        thanks: config.thanks ?? '',
        fields: asked.map(({ field, property }) => ({
          id: property.id,
          type: property.type as FormQuestion['type'],
          label: field.label ?? (property.id === TITLE_PROPERTY.id ? '' : property.name),
          help: field.help ?? '',
          required: property.id === TITLE_PROPERTY.id || field.required === true,
          ...(property.config.options ? { options: property.config.options } : {}),
          ...(property.type === 'file' ? { multiple: property.config.multiple ?? true } : {}),
          ...(property.config.withTime ? { withTime: true } : {}),
        })),
        ticket: ticketFor(record.viewId, principal),
      })
    },

    async submit(principal, token, answer, admit = () => true) {
      const found = await answerable(principal, token)
      if (!found.ok) return found
      const { record, view, opened, owner } = found.value
      const nonce = checkTicket(answer.ticket, record.viewId, principal)
      if (!nonce.ok) return nonce
      // A script that fills in what nobody sees is told that all went well.
      if (answer.website) return ok({})
      const parsed = await read(principal, configOf(view, opened), opened, record.audience, answer.values)
      if (!parsed.ok) return parsed
      let page: PageRecord | undefined
      const take = async (): Promise<Result<string, AppError>> => {
        // Counted only here, after everything that can be refused: rubbish does not use up what others may send.
        if (!admit()) return err(rateLimited('Too many requests to this form; try again later'))
        if (!await repository.takeAnswer(record.viewId)) return err(fullForm())
        try {
          const added = await service().addRow(
            owner, record.baseId, parsed.value, { source: 'form', formView: record.viewId, submittedBy: principal?.id ?? null },
            (made) => { page = made },
          )
          // What is wrong can name what only the owner of the form may know.
          if (!added.ok) warn('A form could not take an answer', added.error)
        } finally {
          // Only an answer that made a row counts towards what the form takes.
          if (!page) await repository.returnAnswer(record.viewId)
        }
        return page ? ok(page.id) : err(notTaken())
      }
      // The same ticket makes one row, however often its answer is sent.
      const outcome = await idempotency.once(record.ownerId, `base-form:${record.viewId}:${nonce.value}`, JSON.stringify(parsed.value), take)
      switch (outcome.kind) {
        case 'done': return ok(page ? { page, owner, baseId: record.baseId } : {})
        case 'failed': return err(outcome.error)
        case 'mismatch': return err(conflict('This form was sent already; load it again to answer once more'))
        case 'unfinished': return err(conflict('This answer is still being taken'))
      }
    },

    async viewSaved(principal, view) {
      const record = await repository.findForm(view.id)
      if (!record) return
      if (view.type !== 'form') return await repository.removeForm(view.id)
      const approved = new Set(record.approved.split(' '))
      // Renaming or moving the view changes nothing that the form asks.
      if (approved.has(viewPiece(view)) || !principal) return
      const found = await openedView(principal, view.id)
      // Otherwise it stays closed until someone who can stand behind it opens it again.
      if (!found.ok || !found.value.opened.canEdit || await refusalFor(view, found.value.opened, record.audience)) return
      const { opened } = found.value
      // Saving the questions approves those that are new to them, not what happened to a property behind one that was asked before.
      const changedBehind = questionsOf(configOf(view, opened), opened, record.audience).some(({ property }) =>
        approved.has(askedPiece(property)) && propertyPieces(property, record.audience).some((piece) => !approved.has(piece)))
      if (changedBehind) return
      await repository.saveForm({ ...record, ownerId: principal.id, approved: piecesOf(view, opened, record.audience).join(' '), updatedAt: now() })
    },

    viewRemoved: (viewId) => repository.removeForm(viewId),
  }
}
