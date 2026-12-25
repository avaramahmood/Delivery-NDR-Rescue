// Schema-first: every boundary of the system (TMS responses, TMS write payloads, LLM output,
// HTTP request bodies, brand config) is declared here and validated at runtime.
// Silent failure this guards against: TMS or LLM output drifting shape and being half-read as valid.
import { z } from 'zod';

export const SLOT_VALUES = ['morning', 'afternoon', 'evening'] as const;
export const LANG_VALUES = ['en', 'hi', 'hinglish', 'ta'] as const;
export const KNOWN_REASONS = [
  'CUSTOMER_NOT_REACHABLE',
  'ADDRESS_ISSUE',
  'FUTURE_DELIVERY_REQUESTED',
  'CUSTOMER_REFUSED',
  'COD_NOT_READY',
] as const;
export type ReasonCode = (typeof KNOWN_REASONS)[number];

// ---------------------------------------------------------------- TMS reads (loose: extra fields are allowed)

export const NdrSchema = z.looseObject({
  ndr_id: z.string(),
  awb: z.string(),
  brand: z.string(),
  reason_code: z.string(),
  courier_remark: z.string().optional(),
  attempt_no: z.number().int(),
  attempted_at: z.string(),
  payment_mode: z.string(),
  cod_amount: z.number(),
  customer: z.object({
    name: z.string(),
    phone: z.string(),
    preferred_language: z.string().nullable(),
  }),
  address: z.looseObject({ line1: z.string(), city: z.string(), pincode: z.string() }),
  items: z.array(z.looseObject({ sku: z.string(), name: z.string(), qty: z.number() })).default([]),
  status: z.string().optional(),
});
export type Ndr = z.infer<typeof NdrSchema>;

export const NdrPageSchema = z.object({
  data: z.array(NdrSchema),
  page: z.number().int(),
  per_page: z.number().int(),
  total: z.number().int(),
  next_page: z.number().int().nullable(),
});
export type NdrPage = z.infer<typeof NdrPageSchema>;

export const NextAttemptSchema = z.object({ date: z.string(), slot: z.string() }).nullable();

export const ShipmentSchema = z.looseObject({
  awb: z.string(),
  status: z.string(),
  payment_mode: z.string(),
  address: z.looseObject({ line1: z.string(), city: z.string(), pincode: z.string() }),
  next_attempt: NextAttemptSchema,
  opted_out: z.boolean(),
  payment_link: z.string().nullable().optional(),
  timeline: z.array(z.object({ at: z.string(), event: z.string(), detail: z.string().nullable().optional() })).optional(),
});
export type Shipment = z.infer<typeof ShipmentSchema>;

export const PincodeSchema = z.object({ pincode: z.string(), valid: z.boolean(), serviceable: z.boolean() });
export type PincodeResult = z.infer<typeof PincodeSchema>;

export const TmsErrorBodySchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

// ---------------------------------------------------------------- TMS writes (strict: we control these)

export const ReattemptPayload = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: z.enum(SLOT_VALUES),
  note: z.string().max(200).optional(),
});
export const AddressPayload = z.strictObject({
  line1: z.string().min(3).max(200),
  landmark: z.string().max(120).optional(),
  city: z.string().min(2),
  pincode: z.string().regex(/^[1-9]\d{5}$/),
});
export const PaymentModePayload = z.strictObject({ mode: z.literal('prepaid') });
export const RtoPayload = z.strictObject({ reason: z.string().min(2).max(200) });
export const OptOutPayload = z.strictObject({});

export const WRITE_ACTIONS = ['reattempt', 'address', 'payment_mode', 'rto', 'opt_out'] as const;
export type WriteAction = (typeof WRITE_ACTIONS)[number];
export const WRITE_PAYLOADS = {
  reattempt: ReattemptPayload,
  address: AddressPayload,
  payment_mode: PaymentModePayload,
  rto: RtoPayload,
  opt_out: OptOutPayload,
} as const;
export type WritePayload<A extends WriteAction> = z.infer<(typeof WRITE_PAYLOADS)[A]>;

// ---------------------------------------------------------------- agent outcomes

export const OUTCOMES = [
  'reattempt',
  'address_update',
  'prepaid',
  'rto',
  'opt_out',
  'close_politely',
  'no_reply',
  'handed_off',
] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const RESCUED_OUTCOMES: Outcome[] = ['reattempt', 'address_update', 'prepaid'];

// ---------------------------------------------------------------- LLM output (fallback NLU)

export const LlmIntentSchema = z.object({
  intent: z.enum([
    'reschedule',
    'address',
    'prepaid',
    'refuse',
    'discount',
    'abuse',
    'opt_out',
    'off_topic',
    'question',
    'confirm_yes',
    'confirm_no',
    'want_delivery',
    'unknown',
  ]),
  day_offset: z.number().int().min(0).max(7).nullable(),
  slot: z.enum(SLOT_VALUES).nullable(),
  confidence: z.number().min(0).max(1),
});
export type LlmIntent = z.infer<typeof LlmIntentSchema>;

// ---------------------------------------------------------------- HTTP bodies

export const EvalStartBody = z.object({ awb: z.string().min(1).max(64), tms_api_key: z.string().min(1).max(200) });
export const MessageBody = z.object({ text: z.string().max(2000) });
export const OpsActionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('reattempt'), payload: ReattemptPayload.omit({ note: true }) }),
  z.object({ action: z.literal('address'), payload: AddressPayload.omit({ city: true }) }),
  z.object({ action: z.literal('payment_mode'), payload: PaymentModePayload }),
  z.object({ action: z.literal('rto'), payload: RtoPayload }),
]);
export const SandboxNdrBody = z.object({
  reason_code: z.enum(KNOWN_REASONS),
  language: z.enum(LANG_VALUES),
  customer_name: z.string().min(1).max(60),
});

export const ROLES = ['viewer', 'agent', 'admin'] as const;
export type Role = (typeof ROLES)[number];

// ---------------------------------------------------------------- brand config (G2)

export const BrandConfigSchema = z.object({
  tone: z.enum(['friendly', 'formal']).default('friendly'),
  allowedActions: z.array(z.enum(['reattempt', 'address', 'payment_mode', 'rto'])).default(['reattempt', 'address', 'payment_mode', 'rto']),
  languages: z.array(z.enum(LANG_VALUES)).default([...LANG_VALUES]),
  opsContact: z.string().optional(),
});
export type BrandConfig = z.infer<typeof BrandConfigSchema>;
export const BrandsFileSchema = z.object({
  default: BrandConfigSchema,
  brands: z.record(z.string(), BrandConfigSchema.partial()).default({}),
});
