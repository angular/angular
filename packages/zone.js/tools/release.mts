/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * @fileoverview
 * This script orchestrates the release process for zone.js.
 * It handles versioning, changelog generation, building, and publishing.
 */

// tslint:disable:no-console
import {input, select} from '@inquirer/prompts';
import chalk from 'chalk';
import {ConventionalChangelog, defaultCommitTransform, type Commit} from 'conventional-changelog';
import semver from 'semver';
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {exec as nodeExec, execFile, spawn, type SpawnOptions} from 'node:child_process';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {join} from 'node:path';

const exec = promisify(nodeExec);

const EXIT_GATE_AR_REPO_PATH = 'us-npm.pkg.dev/oss-exit-gate-prod/angular--npm/';
const EXIT_GATE_AR_REGISTRY_URL = `https://${EXIT_GATE_AR_REPO_PATH}`;
const EXIT_GATE_MANIFEST_BUCKET_PREFIX =
  'gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests';
const EXIT_GATE_AR_TOKEN_ENV_VAR = 'EXIT_GATE_AR_TOKEN';
const ZONE_NPM_TAG = 'latest';
const SINGLE_LINE_NO_WHITESPACE_REGEX = /^[^\s\r\n]+$/;
const COMMIT_SHA_REGEX = /^[0-9a-fA-F]{7,40}$/;
const GLOB_CHAR_REGEX = /[*?[\]]/;
const GCLOUD_NOT_FOUND_ERROR_MESSAGE =
  'Failed to execute "gcloud". Please ensure the Google Cloud SDK is installed and available in your PATH.';

/** The absolute path to the repository root. */
const rootPath = join(import.meta.dirname, '../../..');

/** The path to the `package.json` file for zone.js. */
const packageJsonPath = join(rootPath, 'packages/zone.js/package.json');

/** The path to the `CHANGELOG.md` file for zone.js. */
const changelogPath = join(rootPath, 'packages/zone.js/CHANGELOG.md');

async function main(): Promise<void> {
  // Ensure we are in the root directory
  process.chdir(rootPath);

  const choice = await select({
    message: 'What do you want to do?',
    choices: [
      {name: '1. Create a PR for release', value: 'create-pr'},
      {name: '2. Cut a release (publish) - after PR merge', value: 'cut-release'},
    ],
  });

  if (choice === 'create-pr') {
    await createPrWorkflow();
  } else {
    await cutReleaseWorkflow();
  }
}

/**
 * Workflow for creating a PR for release.
 * 1. Clean node_modules and install.
 * 2. Determine previous tag.
 * 3. Update version in package.json.
 * 4. Generate changelog.
 * 5. Dry run build.
 * 6. Create branch and commit.
 * 7. Push and suggest PR.
 */
async function createPrWorkflow(): Promise<void> {
  // Ensure the user has a clean working directory.
  await checkCleanWorkingDirectory();
  // Ensure there is a github token.
  ensureGithubToken();

  console.log(chalk.blue('Preparing for release PR...'));

  // rm -rf node_modules && pnpm install
  await cleanAndInstall();

  const currentVersion = await getCurrentVersion();
  const previousTag = await getPreviousTag();
  const newVersion = await getNewVersion(currentVersion);
  const tagName = `zone.js-${newVersion}`;

  console.log(
    chalk.blue(`Releasing zone.js version ${tagName}. Previous release was ${previousTag}.`),
  );

  // Update version in package.json
  await updatingPackageJsonVersion(newVersion);

  // Generate changelog
  console.log(chalk.blue('Generating changelog...'));
  await generateChangelog(previousTag, newVersion);

  console.log(chalk.yellow(`Please review the changes in ${changelogPath}`));
  await input({
    message: 'Please press Enter to proceed after reviewing the changelog.',
  });

  // Dry run build
  console.log(chalk.blue('Running dry run build...'));
  await execAndStream('pnpm', [
    'bazel',
    'build',
    '//packages/zone.js:npm_package',
    `--workspace_status_command="echo STABLE_PROJECT_VERSION ${newVersion}"`,
  ]);

  // Create branch
  const releaseBranch = `release_${tagName}-${Date.now()}`;
  console.log(chalk.blue(`Creating branch ${releaseBranch}...`));
  await exec(`git checkout -b "${releaseBranch}"`);

  // Add files
  await exec(`git add packages/zone.js/CHANGELOG.md packages/zone.js/package.json`);
  const commitMessage = `release: cut the ${tagName} release`;
  await exec(`git commit -m "${commitMessage}"`);

  // Push
  const forkRemote = await getForkRemoteName();
  console.log(chalk.blue(`Pushing to ${forkRemote}...`));
  await exec(`git push ${forkRemote} "${releaseBranch}"`);

  const {stdout: remoteUrl} = await exec(`git remote get-url ${forkRemote}`);
  const {owner, repo} = getRepoDetails(remoteUrl);
  const prUrl =
    owner === 'angular'
      ? `https://github.com/angular/angular/compare/main...${releaseBranch}`
      : `https://github.com/angular/angular/compare/main...${owner}:${repo}:${releaseBranch}`;

  console.log(chalk.yellow(`Please create a pull request by visiting: ${prUrl}`));

  const continueToPublish = await select({
    message: 'Do you want to continue to the publish step once the PR is merged?',
    choices: [
      {
        name: 'Yes, I will merge the PR and then continue to publish from here.',
        value: true,
      },
      {
        name: 'No, I will run the publish step separately later.',
        value: false,
      },
    ],
  });

  if (continueToPublish) {
    await input({
      message:
        'Please create the pull request, get it merged, and then press Enter to continue to publish.',
    });
    await cutReleaseWorkflow();
  }
}

/**
 * Workflow for cutting a release.
 * 1. Checkout upstream/main.
 * 2. Find SHA of the release commit.
 * 3. Checkout SHA.
 * 4. Build.
 * 5. Stage to Artifact Registry and publish via OSS Exit Gate.
 * 6. Tag and push.
 */
async function cutReleaseWorkflow(): Promise<void> {
  await checkCleanWorkingDirectory();

  const upstreamRemote = await getUpstreamRemote();

  console.log(chalk.blue(`Fetching from ${upstreamRemote}...`));
  await exec(`git fetch ${upstreamRemote} main`);
  await exec(`git checkout FETCH_HEAD`);

  await cleanAndInstall();

  const currentVersion = await getCurrentVersion();
  const tagName = `zone.js-${currentVersion}`;

  console.log(chalk.blue(`Looking for release commit for ${tagName}...`));
  const commitMessagePattern = `release: cut the ${tagName} release`;
  const {stdout: sha} = await exec(
    `git log FETCH_HEAD --grep="^${commitMessagePattern}" --format=format:%H -n 1`,
  );

  const trimmedSha = sha.trim();
  if (!trimmedSha) {
    throw new Error(`Could not find commit with message containing: "${commitMessagePattern}"`);
  }

  console.log(chalk.green(`Found release SHA: ${trimmedSha}`));
  console.log(chalk.blue(`Checking out ${trimmedSha}...`));
  await exec(`git checkout ${trimmedSha}`);

  // Build
  console.log(chalk.blue('Building for release...'));
  await execAndStream('pnpm', [
    'bazel',
    'build',
    '//packages/zone.js:npm_package',
    '--config=release',
    `--workspace_status_command="echo STABLE_PROJECT_VERSION ${currentVersion}"`,
  ]);

  // Publish via OSS Exit Gate
  console.log(chalk.yellow('Ready to publish via OSS Exit Gate.'));
  await ensureExitGateAdcLogin();

  await input({
    message: `Press Enter to stage zone.js@${currentVersion} to Artifact Registry and upload the OSS Exit Gate manifest (tag: ${ZONE_NPM_TAG}).`,
  });

  await publishViaExitGate(
    join(rootPath, 'dist/bin/packages/zone.js/npm_package'),
    currentVersion,
    trimmedSha,
    ZONE_NPM_TAG,
  );

  // Tag
  console.log(chalk.blue(`Tagging ${tagName}...`));
  await exec(`git tag ${tagName} ${trimmedSha}`);

  console.log(chalk.blue(`Pushing tag ${tagName} to ${upstreamRemote}...`));
  // Note: pushing to upstream requires permissions.
  try {
    await execAndStream('git', ['push', upstreamRemote, tagName]);
  } catch (err) {
    console.error(
      chalk.yellow(
        `\nnpm publish succeeded and local tag "${tagName}" was created, but pushing failed.\n` +
          `Push it manually with: git push ${upstreamRemote} ${tagName}`,
      ),
    );
    throw err;
  }

  console.log(chalk.green('Zone.js release complete!'));
}

async function cleanAndInstall() {
  console.log(chalk.blue('Cleaning and installing dependencies...'));
  await exec('git clean -dxf');
  await execAndStream('pnpm', ['install', '--frozen-lockfile']);
}

async function checkCleanWorkingDirectory(): Promise<void> {
  const {stdout: status} = await exec('git status --porcelain');
  if (status.length > 0) {
    throw new Error('Your working directory is not clean. There are uncommitted changes.');
  }
}

async function getCurrentVersion(): Promise<string> {
  const manifest = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  return manifest.version;
}

async function getNewVersion(currentVersion: string): Promise<string> {
  const suggestedVersion = semver.inc(currentVersion, 'patch') ?? currentVersion;

  const newVersion = await input({
    message: 'Enter the new version number',
    default: suggestedVersion,
    validate: (value) => {
      if (!semver.valid(value)) {
        return chalk.red('Please enter a valid version number.');
      }
      if (semver.lte(value, currentVersion)) {
        return chalk.red(
          `Please enter a version number greater than the current version (${currentVersion}).`,
        );
      }
      return true;
    },
  });
  return newVersion;
}

async function getPreviousTag(): Promise<string> {
  const {stdout: tags} = await exec(`git tag --list "zone.js-*"`);
  const versions = tags
    .trim()
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => t.startsWith('zone.js-'))
    .map((t) => t.slice('zone.js-'.length))
    .filter((v) => semver.valid(v));

  if (versions.length === 0) {
    throw new Error('No previous release tags found.');
  }

  // Sort versions in descending order
  versions.sort((a, b) => semver.rcompare(a, b));

  return `zone.js-${versions[0]}`;
}

async function updatingPackageJsonVersion(newVersion: string): Promise<void> {
  const manifest = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  manifest.version = newVersion;
  await writeFile(packageJsonPath, JSON.stringify(manifest, undefined, 2) + '\n');
}

const CHANGELOG_COMMIT_TYPES = new Set(['feat', 'fix', 'perf', 'revert']);

/**
 * Matches both Git's default `Revert "..."` format and Angular's `revert: ...` format
 * (per `contributing-docs/commit-message-guidelines.md`) so same-release reverts are cancelled.
 */
const REVERT_PATTERN =
  /^(?:Revert|revert:)\s+"?([^\r\n]+?)"?(?:\r?\n|$)[\s\S]*?This reverts commit ([0-9a-f]{7,40})\b/i;

const ZONE_SCOPE_HEADER_REGEX = /\(zone\.js\):/;

function shouldIncludeCommit(commit: Commit): boolean {
  if (commit.revert) {
    return (
      typeof commit.revert.header === 'string' && ZONE_SCOPE_HEADER_REGEX.test(commit.revert.header)
    );
  }
  if (commit.type === 'revert' && commit.scope === null) {
    return typeof commit.subject === 'string' && ZONE_SCOPE_HEADER_REGEX.test(commit.subject);
  }
  if (commit.scope !== 'zone.js') {
    return false;
  }
  return (
    commit.notes.length > 0 || (commit.type !== null && CHANGELOG_COMMIT_TYPES.has(commit.type))
  );
}

async function generateChangelog(previousTag: string, version: string): Promise<void> {
  // Intentionally uses conventional-changelog's default minimal template (matching the 0.16.x
  // CHANGELOG.md format without requiring an extra preset dependency).
  const generator = new ConventionalChangelog(rootPath)
    .readPackage()
    .tags({prefix: 'zone.js-'})
    .commits({from: previousTag, to: 'HEAD', filterReverts: true}, {revertPattern: REVERT_PATTERN})
    .context({version})
    .options({
      transformCommit(commit, params) {
        if (!shouldIncludeCommit(commit)) {
          return null;
        }
        return defaultCommitTransform(commit, params);
      },
    });

  let generated = '';
  for await (const chunk of generator.write()) {
    generated += chunk;
  }

  const existing = await readFile(changelogPath, 'utf8');
  await writeFile(changelogPath, generated ? `${generated}\n${existing}` : existing);
}

async function ensureExitGateAdcLogin(): Promise<void> {
  try {
    await getGcloudAdcToken();
    console.log(chalk.green('Authenticated with Google Cloud Application Default Credentials.'));
  } catch (error) {
    if (error instanceof Error && error.message === GCLOUD_NOT_FOUND_ERROR_MESSAGE) {
      throw error;
    }
    console.log(
      chalk.yellow(
        'Not authenticated with Google Cloud Application Default Credentials. Logging in now...',
      ),
    );
    await spawnInteractiveNoShell('gcloud', ['auth', 'application-default', 'login']);
    await getGcloudAdcToken();
  }
}

async function getGcloudAdcToken(): Promise<string> {
  const args = ['auth', 'application-default', 'print-access-token', '--quiet'];
  let rawOutput: string;
  try {
    rawOutput = await new Promise<string>((resolvePromise, rejectPromise) => {
      execFile('gcloud', args, {encoding: 'utf8', shell: false}, (error, stdout) => {
        if (error) {
          rejectPromise(error);
          return;
        }
        resolvePromise(stdout);
      });
    });
  } catch (error) {
    if (isEnoentError(error)) {
      throw new Error(GCLOUD_NOT_FOUND_ERROR_MESSAGE);
    }
    const rawCode =
      error !== null && typeof error === 'object' && 'code' in error
        ? (error as {code?: unknown}).code
        : undefined;
    const errorCode =
      typeof rawCode === 'number' || (typeof rawCode === 'string' && rawCode !== '')
        ? ` (code: ${String(rawCode)})`
        : '';
    throw new Error(
      `Failed to obtain GCP access token via "gcloud auth application-default print-access-token"${errorCode}.`,
    );
  }

  const token = rawOutput.trim();
  if (!SINGLE_LINE_NO_WHITESPACE_REGEX.test(token)) {
    throw new Error(
      'Received an empty or malformed access token from "gcloud". ' +
        'Expected a single-line non-empty token without whitespace.',
    );
  }
  return token;
}

function buildIsolatedNpmEnv(
  userconfigPath: string,
  globalconfigPath: string,
  cacheDir: string,
  extraEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^npm_config_/i.test(key)) {
      env[key] = value;
    }
  }
  env['NPM_CONFIG_USERCONFIG'] = userconfigPath;
  env['NPM_CONFIG_GLOBALCONFIG'] = globalconfigPath;
  env['NPM_CONFIG_CACHE'] = cacheDir;
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

async function publishViaExitGate(
  packagePath: string,
  version: string,
  releaseSha: string,
  npmTag: string,
): Promise<void> {
  const parsedVersion = semver.parse(version);
  if (parsedVersion === null || parsedVersion.format() !== version) {
    throw new Error(`Invalid SemVer version "${version}" for OSS Exit Gate manifest.`);
  }
  if (!COMMIT_SHA_REGEX.test(releaseSha)) {
    throw new Error(`Invalid commit SHA "${releaseSha}" for OSS Exit Gate manifest.`);
  }

  const accessToken = await getGcloudAdcToken();
  const tempDir = await mkdtemp(join(tmpdir(), 'zonejs-exit-gate-'));

  try {
    await chmod(tempDir, 0o700);

    const emptyNpmrcPath = join(tempDir, 'empty.npmrc');
    await writeFile(emptyNpmrcPath, '', {mode: 0o600});

    const arNpmrcPath = join(tempDir, 'ar.npmrc');
    const npmrcContent =
      [
        `registry=${EXIT_GATE_AR_REGISTRY_URL}`,
        `//${EXIT_GATE_AR_REPO_PATH}:_authToken=\${${EXIT_GATE_AR_TOKEN_ENV_VAR}}`,
        'provenance=false',
      ].join('\n') + '\n';
    await writeFile(arNpmrcPath, npmrcContent, {mode: 0o600});

    const publishEnv = buildIsolatedNpmEnv(
      arNpmrcPath,
      emptyNpmrcPath,
      join(tempDir, 'npm-cache'),
      {
        NPM_CONFIG_PROVENANCE: 'false',
        [EXIT_GATE_AR_TOKEN_ENV_VAR]: accessToken,
      },
    );

    console.log(chalk.blue(`Staging zone.js@${version} to ${EXIT_GATE_AR_REGISTRY_URL}...`));
    await execFileRedacted(
      'npm',
      [
        'publish',
        packagePath,
        '--access',
        'public',
        '--tag',
        npmTag,
        '--registry',
        EXIT_GATE_AR_REGISTRY_URL,
      ],
      {cwd: tempDir, env: publishEnv, secret: accessToken},
    );

    const manifest = {
      publish_all: false,
      publishing_groups: [{packages: [{name: 'zone.js', version}]}],
      registry_config: {
        npm: {
          tags: [npmTag],
        },
      },
    };
    const manifestFileName = `manifest-${parsedVersion.format()}-${releaseSha.slice(0, 8)}-${Date.now()}.json`;
    const localManifestPath = join(tempDir, manifestFileName);
    if (GLOB_CHAR_REGEX.test(localManifestPath)) {
      throw new Error(
        `Invalid local manifest path "${localManifestPath}". Path must not contain glob characters.`,
      );
    }
    const manifestGcsUri = `${EXIT_GATE_MANIFEST_BUCKET_PREFIX}/${manifestFileName}`;
    await writeFile(localManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {mode: 0o600});

    console.log(chalk.blue(`Uploading OSS Exit Gate manifest to ${manifestGcsUri}...`));
    await execFileRedacted(
      'gcloud',
      [
        'storage',
        'cp',
        '--content-type=application/json',
        '--quiet',
        localManifestPath,
        manifestGcsUri,
      ],
      {env: {...process.env, CLOUDSDK_AUTH_ACCESS_TOKEN: accessToken}, secret: accessToken},
    );
    console.log(
      chalk.green(`Uploaded OSS Exit Gate manifest to ${manifestGcsUri}. Publish queued.`),
    );
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}

function execFileRedacted(
  command: string,
  args: string[],
  options: {cwd?: string; env: NodeJS.ProcessEnv; secret: string},
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        encoding: 'utf8',
        shell: false,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (command === 'gcloud' && isEnoentError(error)) {
            rejectPromise(new Error(GCLOUD_NOT_FOUND_ERROR_MESSAGE));
            return;
          }
          const output = [stderr, stdout]
            .map((part) => part.trim())
            .filter(Boolean)
            .join('\n');
          const suffix = output ? `\n${output.replaceAll(options.secret, '[REDACTED]')}` : '';
          const code =
            typeof error.code === 'number' || typeof error.code === 'string'
              ? error.code
              : 'unknown';
          rejectPromise(
            new Error(`Command "${command} ${args.join(' ')}" failed (code: ${code}).${suffix}`),
          );
          return;
        }
        resolvePromise();
      },
    );
  });
}

function spawnInteractiveNoShell(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: false,
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(
          new Error(`Command "${command} ${args.join(' ')}" failed with exit code ${code}`),
        );
      }
    });
    child.on('error', (error) => {
      if (command === 'gcloud' && isEnoentError(error)) {
        rejectPromise(new Error(GCLOUD_NOT_FOUND_ERROR_MESSAGE));
        return;
      }
      rejectPromise(error);
    });
  });
}

function isEnoentError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as {code?: unknown}).code === 'ENOENT'
  );
}

function execAndStream(command: string, args: string[], options: SpawnOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(`${command} ${args.join(' ')}`, [], {
      ...options,
      stdio: 'inherit',
      shell: true,
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command "${command} ${args.join(' ')}" failed with exit code ${code}`));
      }
    });
    child.on('error', reject);
  });
}

function ensureGithubToken(): string {
  const token = process.env['GITHUB_TOKEN'] ?? process.env['TOKEN'];
  if (!token) {
    console.warn(
      chalk.yellow(
        'GITHUB_TOKEN nor TOKEN environment variable is set. GitHub operations might fail or prompt for credentials.',
      ),
    );
    return '';
  }
  return token;
}

async function getGitRemotes(): Promise<Map<string, string>> {
  const {stdout} = await exec('git remote -v');
  const remotes = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const parts = line.split(/\s+/);
    if (parts.length >= 2) {
      const [name, url] = parts;
      remotes.set(name, url);
    }
  }
  return remotes;
}

async function getUpstreamRemote(): Promise<string> {
  const remotes = await getGitRemotes();
  const isUpstreamAngular = (url: string) =>
    /github\.com[/:]angular\/angular(?:\.git)?$/i.test(url);

  const upstreamUrl = remotes.get('upstream');
  if (upstreamUrl && isUpstreamAngular(upstreamUrl)) {
    return 'upstream';
  }

  for (const [name, url] of remotes) {
    if (isUpstreamAngular(url)) {
      return name;
    }
  }

  return 'git@github.com:angular/angular.git';
}

async function getForkRemoteName(): Promise<string> {
  const remotes = await getGitRemotes();

  const candidates: string[] = [];
  for (const [name, url] of remotes) {
    if (getRepoDetails(url).owner !== 'angular') {
      candidates.push(name);
    }
  }

  if (candidates.includes('origin')) {
    return 'origin';
  }

  if (candidates.length === 0) {
    // If no fork found, might be directly on upstream or just no fork configured.
    // Return origin as fallback.
    return 'origin';
  }

  if (candidates.length === 1) {
    return candidates[0];
  }

  return await select({
    message: 'Which remote should be used as your fork?',
    choices: candidates.map((c) => ({value: c})),
  });
}

function getRepoDetails(remoteUrl: string): {owner: string; repo: string} {
  const match = remoteUrl.trim().match(/github\.com[/:]([\w-]+)\/([\w-]+?)(?:\.git)?$/);
  return {
    owner: match ? match[1] : 'angular',
    repo: match ? match[2] : 'angular',
  };
}

main().catch((err) => {
  console.error(chalk.red(err));
  process.exit(1);
});
