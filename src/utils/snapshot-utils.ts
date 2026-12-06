import { logger } from '../main.js'
import { getOperationHistoryRepository, getSnapshotRepository } from '../db.js'
import { OperationHistory, OperationStatus } from '../entities/OperationHistory.js'
import { NoteSnapshotData, Snapshot, SnapshotType } from '../entities/Snapshot.js'
import { getClipById } from './obj-utils.js'
import { FindOneOptions } from 'typeorm'
import { editMidiState } from './midi-state.js'
import { ErrorTypes } from '../mcp/error-handler.js'
import { ApiError } from '../mcp/error-handler.js'

export async function createOperationHistory(
    operation: Omit<OperationHistory, 'id' | 'createdAt'>
): Promise<number> {
    const repo = getOperationHistoryRepository()
    try {
        const newHistory = repo.create(operation)
        const savedHistory = await repo.save(newHistory)
        return savedHistory.id
    } catch (err) {
        logger.error('Failed to create operation history', err)
        throw err
    }
}

export async function updateOperationHistoryById(
    id: number,
    operation: Partial<Omit<OperationHistory, 'id' | 'createdAt'>>
): Promise<void> {
    const repo = getOperationHistoryRepository()
    try {
        const result = await repo.update(id, operation)
        if (result.affected === 0) {
            logger.warn(`Operation history with id ${id} not found for update.`)
        }
    } catch (err) {
        logger.error('Failed to update operation history', err)
        throw err
    }
}

export async function getOperationHistoriesPage(page: number, pageSize: number): Promise<OperationHistory[]> {
    const repo = getOperationHistoryRepository()
    try {
        return await repo.find({
            order: { createdAt: 'DESC' },
            skip: (page - 1) * pageSize,
            take: pageSize,
        })
    } catch (err) {
        logger.error('Failed to get operation histories', err)
        throw err
    }
}

export async function getOperationHistoryById(id: number): Promise<OperationHistory | null> {
    const repo = getOperationHistoryRepository()
    try {
        return await repo.findOneBy({ id })
    } catch (err) {
        logger.error('Failed to get operation history by id', err)
        throw err
    }
}

export async function createSnapshot(
    snapshotData: Omit<Snapshot, 'id' | 'createdAt' | 'updatedAt'>
): Promise<number> {
    const repo = getSnapshotRepository()
    try {
        const newSnapshot = repo.create(snapshotData)
        const savedSnapshot = await repo.save(newSnapshot)
        return savedSnapshot.id
    } catch (err) {
        logger.error('Failed to create snapshot', err)
        throw err
    }
}

export async function getSnapShotByHistoryId(historyId: number): Promise<Snapshot | null> {
    const repo = getSnapshotRepository()
    try {
        const options: FindOneOptions<Snapshot> = {
            where: { history_id: historyId },
        }
        return await repo.findOne(options)
    } catch (err) {
        logger.error('Failed to get snapshot by history_id', err)
        throw err
    }
}

export async function rollbackByHistoryId(historyId: number, expectedRev: string) {
    const history = await getOperationHistoryById(historyId)
    if (!history) {
        throw ErrorTypes.NOT_FOUND(`Operation history not found for historyId: ${historyId}`)
    }

    history.status = typeof history.status !== 'number' ? Number(history.status) : history.status
    if (history.status !== OperationStatus.SUCCESS) {
        throw ErrorTypes.INTERNAL_ERROR(`Operation history with id ${historyId} is not successful, cannot be rolled back.`)
    }

    const snapshot = await getSnapShotByHistoryId(historyId)
    if (!snapshot) {
        const result = JSON.parse(history.execution_result || '{}')
        const input = JSON.parse(history.input_params || '{}')
        if (result.undo_token && input.clip_id) return rollbackNoteSnapshot({ clip_id: input.clip_id, notes: [] }, expectedRev, result.undo_token)
        throw ErrorTypes.NOT_FOUND(`Snapshot not found for historyId: ${historyId}`)
    }
    if (!snapshot.snapshot_data) {
        throw ErrorTypes.INTERNAL_ERROR(`Snapshot data is empty for historyId: ${historyId}`)
    }

    switch (snapshot.snapshot_type) {
        case SnapshotType.NOTE:
            {
                const noteData = JSON.parse(snapshot.snapshot_data) as NoteSnapshotData
                const result = JSON.parse(history.execution_result || '{}')
                return rollbackNoteSnapshot(noteData, expectedRev, result.undo_token)
            }
        default:
            throw ErrorTypes.INTERNAL_ERROR('Unsupported snapshot type')
    }
}

async function rollbackNoteSnapshot(snapshot: NoteSnapshotData, expectedRev: string, undoToken?: string) {
    if (!undoToken) {
        throw new ApiError('MIDI_UNDO_EXPIRED', 'This history has no selective undo record.', 409, {
            applied: false,
            recovery: 'manual_review',
            action: 'Read the current notes and plan an explicit edit. Legacy full snapshots cannot be restored automatically because that could overwrite user changes.',
        })
    }
    return editMidiState(getClipById(snapshot.clip_id), expectedRev, 'undo', { undo_token: undoToken })
}
