import {z} from 'zod/v4'
import {ApplicationSchema} from './application'
import {DocumentSchema} from './application'

export const ApplicationDocumentReceiptSchema = z.object({application_id: z.string(), document_id: z.string().optional(), application_version: z.number().optional()})

export const ConsentRevokedSchema = z.object({granted: z.literal(false)})

export const HandoffDestinationSchema = z.object({handoff_url: z.string()})

export const ChineseDisplaySchema = z.array(z.string())

export const ApplicationIdSchema = z.object({application_id: z.string()})

export const ApplicationListSchema = z.array(ApplicationSchema)

export const DocumentListSchema = z.array(DocumentSchema)
