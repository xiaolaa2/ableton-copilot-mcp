import { z } from 'zod'
import { tool } from '../mcp/decorators/tool.js'
import { expectedRevision } from '../utils/midi-state.js'
import { getOperationHistoriesPage, getSnapShotByHistoryId, rollbackByHistoryId } from '../utils/snapshot-utils.js'

class HistoryTools {

    @tool({
        name: 'get_operation_histories',
        description: 'Get paginated MCP tool operation histories (defaults to page 1, page_size 20).',
        paramsSchema: {
            page: z.number().int().min(1).default(1).describe('1-based page number (default 1)'),
            page_size: z.number().int().min(1).max(100).default(20).describe('Items per page, 1–100 (default 20)'),
        }
    })
    async getOperationHistories({ page = 1, page_size = 20 }: { page?: number, page_size?: number }) {
        return getOperationHistoriesPage(page, page_size)
    }

    @tool({
        name: 'get_snapshot_by_history_id',
        description: 'get snapshot by history id',
        paramsSchema: {
            history_id: z.number().describe('The id of the operation history. Must be a value greater than 0.'),
        }
    })
    async getSnapshotById({ history_id }: { history_id: number }) {
        return getSnapShotByHistoryId(history_id)
    }

    @tool({
        name: 'rollback_by_history_id',
        description: `Selectively undo only the notes/fields changed by this operation. Preserves unrelated user edits; affected fields changed again cause MIDI_UNDO_CONFLICT. Requires expected_rev from a fresh full read.
        Undo records expire after 30 minutes, eviction, or Remote Script restart; legacy snapshots cannot be restored automatically`,
        paramsSchema: {
            history_id: z.number().describe('The id of the operation history.'),
            expected_rev: expectedRevision,
        }
    })
    async rollbackByHistoryId({ history_id, expected_rev }: { history_id: number, expected_rev: string }) {
        return rollbackByHistoryId(history_id, expected_rev)
    }
}

export default HistoryTools