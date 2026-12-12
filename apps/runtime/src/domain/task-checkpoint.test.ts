
import {
    describe,
    it,
    expect
} from 'vitest';

import {
    MAX_CHECKPOINT_COMPLETED_ITEMS,
    MAX_CHECKPOINT_VERSION,
    isValidCheckpointCompletedItems,
    isValidCheckpointVersion
} from './task-checkpoint.js';


// =====================================================
// 1. Checkpoint Domain Contract Tests
// =====================================================

describe('Checkpoint Domain Contract Tests', () => {


    // -------------------------------------------------
    // 1.1 completedItems
    // -------------------------------------------------

    describe('completedItems Validation', () => {

        it('应该接受最小值 0', () => {

            expect(
                isValidCheckpointCompletedItems(0)
            ).toBe(true);
        });


        it('应该接受 PostgreSQL INTEGER 最大值', () => {

            expect(
                MAX_CHECKPOINT_COMPLETED_ITEMS
            ).toBe(2_147_483_647);

            expect(
                isValidCheckpointCompletedItems(
                    MAX_CHECKPOINT_COMPLETED_ITEMS
                )
            ).toBe(true);
        });


        it('应该拒绝负数', () => {

            expect(
                isValidCheckpointCompletedItems(-1)
            ).toBe(false);
        });


        it('应该拒绝小数', () => {

            expect(
                isValidCheckpointCompletedItems(1.5)
            ).toBe(false);
        });


        it('应该拒绝超过 INTEGER 最大值的数值', () => {

            expect(
                isValidCheckpointCompletedItems(
                    MAX_CHECKPOINT_COMPLETED_ITEMS + 1
                )
            ).toBe(false);
        });


        it('应该拒绝 NaN 和 Infinity', () => {

            expect(
                isValidCheckpointCompletedItems(NaN)
            ).toBe(false);

            expect(
                isValidCheckpointCompletedItems(Infinity)
            ).toBe(false);
        });


        it('应该拒绝非 number 类型', () => {

            expect(
                isValidCheckpointCompletedItems('1')
            ).toBe(false);
        });

    });


    // -------------------------------------------------
    // 1.2 checkpointVersion
    // -------------------------------------------------

    describe('checkpointVersion Validation', () => {

        it('应该接受最小版本号 1', () => {

            expect(
                isValidCheckpointVersion(1)
            ).toBe(true);
        });


        it('应该接受最大安全整数', () => {

            expect(
                MAX_CHECKPOINT_VERSION
            ).toBe(Number.MAX_SAFE_INTEGER);

            expect(
                isValidCheckpointVersion(
                    MAX_CHECKPOINT_VERSION
                )
            ).toBe(true);
        });


        it('应该拒绝 0', () => {

            expect(
                isValidCheckpointVersion(0)
            ).toBe(false);
        });


        it('应该拒绝负数', () => {

            expect(
                isValidCheckpointVersion(-1)
            ).toBe(false);
        });


        it('应该拒绝小数', () => {

            expect(
                isValidCheckpointVersion(1.5)
            ).toBe(false);
        });


        it('应该拒绝超过最大安全整数的数值', () => {

            expect(
                isValidCheckpointVersion(
                    MAX_CHECKPOINT_VERSION + 1
                )
            ).toBe(false);
        });


        it('应该拒绝 NaN 和 Infinity', () => {

            expect(
                isValidCheckpointVersion(NaN)
            ).toBe(false);

            expect(
                isValidCheckpointVersion(Infinity)
            ).toBe(false);
        });


        it('应该拒绝非 number 类型', () => {

            expect(
                isValidCheckpointVersion('1')
            ).toBe(false);
        });

    });

});
