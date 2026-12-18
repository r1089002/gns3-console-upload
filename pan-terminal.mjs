import { ConsoleTranscript } from './upload-terminal.mjs?v=20261201-cisco-upload-1';
import { PAN_PAGER_PROMPT, isPrivatePANCommand, panPrompt } from './pan-upload-core.mjs?v=20261218-pan-clean-template-1';

const loginPrompt = /^(?:[\w.-]+\s+)?(?:login|username):$/i;
const passwordPrompt = /^(?:(?:enter|retype|repeat|re-enter|confirm)\s+)?(?:(?:a|the|your)\s+)?(?:(?:old|new|current|confirm|re-enter|retype)\s+)?password\s*:$/i;
const loginFailure = /^(?:Login incorrect|Login failed|Authentication failed|Access denied|Permission denied|Invalid password)[.!]?$/i;
const queuedPANJob = /^(?:Validate|Commit) job enqueued with jobid (\d{1,10})\.?$/i;
const activePANCommit = /^Commit job (\d{1,10}) is in progress\b/i;

function authenticationPrompt(line) {
  if (loginPrompt.test(line) || passwordPrompt.test(line)) return line;
  // A serial erase/redraw can repeat the same prompt without a line break.
  const first = line.slice(0, line.length / 2);
  if (line === first + first && (loginPrompt.test(first) || passwordPrompt.test(first))) return first;
  return '';
}

export class PANTranscript extends ConsoleTranscript {
  constructor() {
    super({showSensitive:true});
    this.lastJobId = null;
    this.login = false;
    this.authPrompt = '';
  }

  get inputPrompt() {
    return this.authPrompt || this.prompt;
  }

  promptForLine(line) {
    // Some consoles redraw the previous terminator before the same manual prompt.
    const redraw = this.mode === 'manual' && this.manualPrompt && line === this.manualPrompt.at(-1) + this.manualPrompt;
    const prompt = panPrompt(redraw ? this.manualPrompt : line);
    if (this.mode === 'upload' && (prompt?.user !== this.uploadIdentity?.user ||
      prompt?.hostname !== this.uploadIdentity?.hostname)) return null;
    return prompt;
  }

  observe(line) {
    if (!line && !this.truncated) return;
    const secretEcho = this.sensitiveInput && line === this.sensitiveInput;
    this.prompt = secretEcho ? '' : this.promptForLine(line)?.text || '';
    this.authPrompt = secretEcho ? '' : authenticationPrompt(line);
    this.login = loginPrompt.test(this.authPrompt);
    this.password = passwordPrompt.test(this.authPrompt);
    this.more = PAN_PAGER_PROMPT.test(line);
    if (this.login) this.lastJobId = null;
    if (!this.protectUploadOutput && this.mode !== 'secret' && line !== this.sensitiveInput) {
      const job = queuedPANJob.exec(line) ?? activePANCommit.exec(line);
      if (job) this.lastJobId = job[1];
    }
  }

  beginInput(value, options) {
    this.manualPrompt = !options?.password && value ? this.prompt : '';
    const continueUpload = this.mode === 'upload' && value === '';
    const privateOutput = this.protectUploadOutput;
    super.beginInput(value, options);
    if (continueUpload) {
      this.mode = 'upload';
      this.protectUploadOutput = privateOutput;
    } else if (!options?.password) this.mode = 'manual';
    this.login = false;
    this.authPrompt = '';
  }

  beginUpload() {
    const identity = this.promptForLine(this.prompt);
    super.beginUpload();
    this.uploadIdentity = identity;
    this.login = false;
    this.authPrompt = '';
  }

  visibleLine(line, partial = false) {
    if (this.truncated) return this.protectUploadOutput ? '' : '[Console-uitvoer ingekort]';
    if (!line || line === this.sensitiveInput || (partial && this.sensitiveInput && this.sensitiveInput.startsWith(line))) return '';
    const prompt = this.promptForLine(line)?.text;
    const auth = authenticationPrompt(line);
    if (this.mode === 'upload' && !prompt && panPrompt(line)) return '';
    if (this.protectUploadOutput) return prompt || '';
    if (auth) return auth;
    // Keep a failed login visible without rendering password echoes or arbitrary sensitive output.
    if (this.mode === 'secret') return prompt || (loginFailure.test(line) ? line : '');
    if (isPrivatePANCommand(line) && !prompt) return '';
    if (partial && !prompt && !PAN_PAGER_PROMPT.test(line)) return '';
    const promptEnd = line.search(/[>#]/);
    const echo = promptEnd > 0 && panPrompt(line.slice(0, promptEnd + 1))
      ? line.slice(promptEnd + 1).trimStart() : line;
    if (echo && this.commandEchoLines.some(command => command.startsWith(echo))) return '';
    return line;
  }
}

