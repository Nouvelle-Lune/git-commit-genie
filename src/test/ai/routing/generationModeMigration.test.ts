import { strict as assert } from 'assert';
import { afterEach, describe, it } from 'mocha';
import sinon = require('sinon');
import * as vscode from 'vscode';
import { migrateGenerationModeSetting } from '../../../services/router/generationModeMigration';

interface Write {
    key: string;
    value: unknown;
    target: vscode.ConfigurationTarget;
}

/**
 * The rename (`onePrompt`→`fast`, `chain`→`deep`) keeps existing settings valid in the editor by
 * rewriting each configured level in place. A rejected write must propagate so activation cannot
 * report a successful migration while a legacy value remains stored.
 */
describe('generation mode migration', () => {
    afterEach(() => sinon.restore());

    it('rewrites a legacy global value to its new name', async () => {
        // A global onePrompt value must become fast so the current settings enum accepts it.
        const writes = stubConfiguration({ globalValue: 'onePrompt' });
        await migrateGenerationModeSetting();
        assert.deepEqual(writes, [
            { key: 'generationMode', value: 'fast', target: vscode.ConfigurationTarget.Global },
        ]);
    });

    it('writes at the level that actually holds the legacy value', async () => {
        // Keeping the rewrite at the owning scope prevents a workspace choice from becoming a global override.
        const writes = stubConfiguration({ globalValue: 'auto', workspaceValue: 'chain' });
        await migrateGenerationModeSetting();
        assert.deepEqual(writes, [
            { key: 'generationMode', value: 'deep', target: vscode.ConfigurationTarget.Workspace },
        ]);
    });

    it('rewrites every level that holds a legacy value, each in place', async () => {
        // Normalizing every scope prevents stale values from resurfacing after overrides are removed while preserving the effective mode.
        const writes = stubConfiguration({
            globalValue: 'onePrompt',
            workspaceValue: 'chain',
            workspaceFolderValue: 'chain',
        });
        await migrateGenerationModeSetting();
        assert.deepEqual(writes, [
            { key: 'generationMode', value: 'deep', target: vscode.ConfigurationTarget.WorkspaceFolder },
            { key: 'generationMode', value: 'deep', target: vscode.ConfigurationTarget.Workspace },
            { key: 'generationMode', value: 'fast', target: vscode.ConfigurationTarget.Global },
        ]);
    });

    it('leaves current values untouched', async () => {
        // Values already in the published enum must not cause unnecessary settings writes.
        const writes = stubConfiguration({ globalValue: 'auto', workspaceValue: 'fast', workspaceFolderValue: 'deep' });
        await migrateGenerationModeSetting();
        assert.deepEqual(writes, []);
    });

    it('propagates the original error when a settings write fails', async () => {
        // Every settings scope must surface its own write rejection unchanged, even after earlier scopes were updated.
        const inspected = {
            globalValue: 'onePrompt',
            workspaceValue: 'chain',
            workspaceFolderValue: 'chain',
        };
        const failureCases = [
            {
                target: vscode.ConfigurationTarget.WorkspaceFolder,
                expectedTargets: [vscode.ConfigurationTarget.WorkspaceFolder],
            },
            {
                target: vscode.ConfigurationTarget.Workspace,
                expectedTargets: [vscode.ConfigurationTarget.WorkspaceFolder, vscode.ConfigurationTarget.Workspace],
            },
            {
                target: vscode.ConfigurationTarget.Global,
                expectedTargets: [
                    vscode.ConfigurationTarget.WorkspaceFolder,
                    vscode.ConfigurationTarget.Workspace,
                    vscode.ConfigurationTarget.Global,
                ],
            },
        ];

        for (const { target, expectedTargets } of failureCases) {
            const writeError = new Error(`read-only settings at ${target}`);
            const writes = stubConfiguration(inspected, { failureTarget: target, failure: writeError });
            await assert.rejects(migrateGenerationModeSetting(), error => error === writeError);
            assert.deepEqual(writes.map(write => write.target), expectedTargets);
            sinon.restore();
        }
    });

    it('does nothing when the setting was never configured', async () => {
        // Undefined values at every configuration level must remain absent rather than being materialized.
        const writes = stubConfiguration({});
        await migrateGenerationModeSetting();
        assert.deepEqual(writes, []);
    });
});

function stubConfiguration(
    inspected: Record<string, unknown>,
    options: { failureTarget?: vscode.ConfigurationTarget; failure?: Error } = {},
): Write[] {
    const writes: Write[] = [];
    const configuration = {
        inspect: () => inspected,
        update: async (key: string, value: unknown, target: vscode.ConfigurationTarget) => {
            writes.push({ key, value, target });
            if (target === options.failureTarget && options.failure) {
                throw options.failure;
            }
        },
    };
    sinon.stub(vscode.workspace, 'getConfiguration')
        .returns(configuration as unknown as vscode.WorkspaceConfiguration);
    return writes;
}
