/*
 * sonar-scanner-npm
 * Copyright (C) SonarSource Sàrl
 * mailto:info AT sonarsource DOT com
 *
 * You can redistribute and/or modify this program under the terms of
 * the Sonar Source-Available License Version 1, as published by SonarSource Sàrl.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the Sonar Source-Available License for more details.
 *
 * You should have received a copy of the Sonar Source-Available License
 * along with this program; if not, see https://sonarsource.com/license/ssal/
 */

import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

const version = '9.7.1.62043';
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const systemRoot = process.env.SYSTEMROOT;
const homeFolder = path.join(os.tmpdir(), 'scanner cache');
const home = mock.method(os, 'homedir', () => homeFolder);
syncBuiltinESMExports();
const { getLatestSonarQube } = await import('./orchestrator/download.js');
home.mock.restore();
syncBuiltinESMExports();
const downloadFolder = path.join(homeFolder, '.sonar');
const outputFolder = path.join(downloadFolder, 'sonarqube');
const zipFile = path.join(downloadFolder, `sonar-application-${version}.zip`);

beforeEach(() => {
  mock.method(console, 'log', () => {});
  mock.method(fs, 'existsSync', () => false);
  mock.method(fs, 'mkdirSync', () => undefined);
  mock.method(fs, 'readdirSync', () => [`sonarqube-${version}`]);
  const file = Object.assign(new EventEmitter(), { close: mock.fn() });
  mock.method(fs, 'createWriteStream', () => file);
  let request = 0;
  mock.method(https, 'get', (_options: unknown, callback: (response: unknown) => void) => {
    const current = request++;
    setImmediate(() => {
      if (current === 0) {
        const response = new EventEmitter();
        callback(response);
        response.emit('data', JSON.stringify({ results: [{ version }] }));
        response.emit('close');
      } else {
        callback({
          statusCode: 200,
          pipe: () => setImmediate(() => file.emit('finish')),
        });
      }
    });
    return new EventEmitter();
  });
  syncBuiltinESMExports();
});

afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', platform);
  if (systemRoot === undefined) delete process.env.SYSTEMROOT;
  else process.env.SYSTEMROOT = systemRoot;
});

function usePlatform(value: string) {
  Object.defineProperty(process, 'platform', { ...platform, value });
}

function missingUnzip() {
  return Object.assign(new Error('unzip is unavailable'), { code: 'ENOENT' });
}

describe('integration orchestrator download', () => {
  for (const currentPlatform of ['linux', 'darwin', 'win32']) {
    it(`extracts with unzip on ${currentPlatform}`, async () => {
      usePlatform(currentPlatform);
      const extract = mock.method(childProcess, 'execFileSync', () => Buffer.alloc(0));
      syncBuiltinESMExports();
      assert.equal(await getLatestSonarQube(), path.join(outputFolder, `sonarqube-${version}`));
      assert.deepEqual(
        extract.mock.calls.map(call => call.arguments),
        [['unzip', ['-o', '-q', zipFile, '-d', outputFolder]]],
      );
    });
  }

  for (const root of ['C:\\Windows Folder', undefined]) {
    it(`uses System32 tar when unzip is missing with SYSTEMROOT ${root}`, async () => {
      usePlatform('win32');
      if (root === undefined) delete process.env.SYSTEMROOT;
      else process.env.SYSTEMROOT = root;
      const extract = mock.method(childProcess, 'execFileSync', () => Buffer.alloc(0));
      extract.mock.mockImplementationOnce(() => {
        throw missingUnzip();
      });
      const mkdir = mock.method(fs, 'mkdirSync', () => undefined);
      syncBuiltinESMExports();
      assert.equal(await getLatestSonarQube(), path.join(outputFolder, `sonarqube-${version}`));
      assert.deepEqual(
        extract.mock.calls.map(call => call.arguments),
        [
          ['unzip', ['-o', '-q', zipFile, '-d', outputFolder]],
          [
            path.join(root || 'C:\\Windows', 'System32', 'tar.exe'),
            ['-xf', zipFile, '-C', outputFolder],
          ],
        ],
      );
      assert.deepEqual(mkdir.mock.calls.at(-1)?.arguments, [outputFolder, { recursive: true }]);
    });
  }

  for (const currentPlatform of ['linux', 'darwin', 'win32']) {
    it(`rejects extraction errors without fallback on ${currentPlatform}`, async () => {
      usePlatform(currentPlatform);
      const error = currentPlatform === 'win32' ? new Error('invalid archive') : missingUnzip();
      const extract = mock.method(childProcess, 'execFileSync', () => {
        throw error;
      });
      syncBuiltinESMExports();
      await assert.rejects(getLatestSonarQube(), candidate => candidate === error);
      assert.equal(extract.mock.callCount(), 1);
    });
  }

  it('rejects if the Windows fallback fails', async () => {
    usePlatform('win32');
    const error = new Error('tar extraction failed');
    const extract = mock.method(childProcess, 'execFileSync', () => {
      throw error;
    });
    extract.mock.mockImplementationOnce(() => {
      throw missingUnzip();
    });
    syncBuiltinESMExports();
    await assert.rejects(getLatestSonarQube(), candidate => candidate === error);
    assert.equal(extract.mock.callCount(), 2);
  });

  it('rejects errors while resolving the extracted directory', async () => {
    mock.method(childProcess, 'execFileSync', () => Buffer.alloc(0));
    const error = new Error('cannot read extracted directory');
    mock.method(fs, 'readdirSync', () => {
      throw error;
    });
    syncBuiltinESMExports();
    await assert.rejects(getLatestSonarQube(), candidate => candidate === error);
  });
});
