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

import type { IncomingMessage } from 'node:http';
import * as https from 'node:https';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import * as mkdirp from 'mkdirp';
import * as os from 'node:os';

const DEFAULT_VERSION = '9.7.1.62043';
const ARTIFACTORY_URL = process.env.ARTIFACTORY_URL || 'https://repox.jfrog.io';
const ARTIFACTORY_ACCESS_TOKEN = process.env.ARTIFACTORY_ACCESS_TOKEN;
const CACHE_PATH = path.join(os.homedir(), '.sonar');
const DEFAULT_SONARQUBE_PATH = path.join(CACHE_PATH, 'sonarqube');

/**
 * Downloads the latest SonarQube Community edition
 * @param cacheFolder The folder where to look for potential SQs and where to download it
 * @returns the path to the folder where it was unpacked
 */
export async function getLatestSonarQube(cacheFolder: string = DEFAULT_SONARQUBE_PATH) {
  const version = await getLatestVersion();
  if (fs.existsSync(cacheFolder)) {
    const sonarqubes = fs.readdirSync(cacheFolder);
    const existingSq = sonarqubes.filter(sq => sq.includes(version));
    if (existingSq.length > 0) {
      const sqFolder = path.join(cacheFolder, existingSq[0]);
      console.log('Found cached version: ' + sqFolder);
      return sqFolder;
    }
  }
  return await download(version);
}

/**
 * Returns the last available SonarQube Community edition version
 *
 * @param url the URL where to get the existing community SQ versions
 */
function getLatestVersion(): Promise<string> {
  const options = buildHttpOptions(
    `/repox/api/search/versions?g=org.sonarsource.sonarqube&a=sonar-application&remote=0&repos=sonarsource-releases&v=*`,
  );
  return new Promise((resolve, reject) => {
    https.get(options, response => {
      let responseData = '';
      response.on('data', data => {
        responseData += data;
      });
      response.on('close', () => {
        try {
          const {
            results: [{ version }],
          } = JSON.parse(responseData);
          resolve(version);
        } catch (error) {
          console.error('Error while parsing response', responseData);
          reject(error);
        }
      });
      response.on('error', error => {
        reject(error);
      });
    });
  });
}

/**
 * Downloads the file at the provided URL and saves it to the path ${downloadFolder}/sonarqube/
 *
 * @param version The SQ version to download
 * @param downloadFolder the folder where the zip is downloaded and unpacked
 * @returns the path to the folder where it was unpacked
 */
function download(
  version: string = DEFAULT_VERSION,
  downloadFolder: string = CACHE_PATH,
): Promise<string> {
  mkdirp.sync(downloadFolder);
  const { options, url } = buildSonarQubeDownloadOptions(version);
  const filename = path.basename(options.path);
  const zipFilePath = path.join(downloadFolder, filename);
  const outputFolderPath = path.join(downloadFolder, 'sonarqube');

  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(zipFilePath);
    console.log(`Downloading ${url} and saving it into ${zipFilePath}`);

    const handleResponse = (response: IncomingMessage) => {
      // Handle redirects (3xx status codes)
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) {
        const redirectUrl = response.headers.location;
        if (redirectUrl) {
          console.log(`Following redirect to ${redirectUrl}`);
          https.get(redirectUrl, handleResponse).on('error', reject);
          return;
        }
      }

      if (response.statusCode !== 200) {
        file.close();
        fs.unlinkSync(zipFilePath);
        reject(
          new Error(
            `Failed to download SonarQube: HTTP ${response.statusCode}. ` +
              `Make sure ARTIFACTORY_ACCESS_TOKEN is set and valid.`,
          ),
        );
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        try {
          file.close();
          console.log('Download Completed');
          extractSonarQube(zipFilePath, outputFolderPath);
          console.log('unzipped in ', outputFolderPath);
          resolve(buildSonarQubePath(outputFolderPath, version));
        } catch (error) {
          reject(error);
        }
      });
      file.on('error', (error: Error) => {
        console.error('Error while downloading file', error);
        reject(error);
      });
    };

    https.get(options, handleResponse).on('error', reject);
  });
}

function extractSonarQube(zipFilePath: string, outputFolderPath: string) {
  try {
    execFileSync('unzip', ['-o', '-q', zipFilePath, '-d', outputFolderPath]);
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    fs.mkdirSync(outputFolderPath, { recursive: true });
    const tarPath = path.join(process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tarPath, ['-xf', zipFilePath, '-C', outputFolderPath]);
  }
}

function buildSonarQubeDownloadOptions(version: string) {
  const options = buildHttpOptions(
    `/repox/sonarsource/org/sonarsource/sonarqube/sonar-application/${version}/sonar-application-${version}.zip`,
  );
  return {
    options,
    url: new URL(options.path, ARTIFACTORY_URL),
  };
}

function buildHttpOptions(path: string) {
  return {
    host: ARTIFACTORY_URL.split('/')[2],
    path,
    headers: {
      Authorization: `Bearer ${ARTIFACTORY_ACCESS_TOKEN}`,
    },
  };
}

function buildSonarQubePath(folder: string, version: string) {
  const sqDir = fs.readdirSync(folder).find(sq => sq.includes(version));
  if (!sqDir) return '';
  return path.join(folder, sqDir);
}
