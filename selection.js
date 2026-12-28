import { SELECTION, sameModel } from './policy.js'

export const initialSelection = () => ({ epoch: 0, provider: null, model: null, explicit: false })

export function foldSelection(state, event) {
  const explicit = event.type === 'model/selection'
  // A request can establish the default route until a selection is recorded.
  // Afterwards retries of an older step cannot move the selection back.
  const model = explicit ? event.data : !state.explicit && event.type === 'request/header' ? event.data.header.config : null
  if (!model) return state
  if (sameModel(state, model)) return explicit && !state.explicit ? { ...state, explicit: true } : state
  return { provider: model.provider, model: model.model, explicit, epoch: state.model === null ? 0 : event.seq + 1 }
}

export function createSelectionProjection(z) {
  const schema = z.object({ epoch: z.number().int().nonnegative(), provider: z.string().nullable(),
    model: z.string().nullable(), explicit: z.boolean() })
  return {
    key: SELECTION,
    stateVersion: 1,
    stateSchema: schema,
    init: initialSelection,
    apply: foldSelection,
    wire: { viewSchema: schema, view: state => state, summary: false },
  }
}
