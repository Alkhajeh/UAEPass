import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { UaePassSignatureLevel, UaePassSigningValidationError } from '@alkhajeh/uaepass-server';
import { sampleDocument } from './config.mjs';
import { nonce } from './http.mjs';
import { matchesSignerIdn, normalizeSignerIdn } from './signer-idn.mjs';

/**
 * Job states:
 *   starting → awaiting → approved → signed
 *   starting → start-failed | start-uncertain
 *   awaiting → canceled | failed
 *   approved → signature-unverified | signer-unverified
 */

/** Keeps only the profile fields that signing needs. */
export function signingProfile({ uuid, idn, userType }) {
  return { uuid, idn, userType };
}

export function eligible(profile, level = UaePassSignatureLevel.Qualified) {
  const eligibleType = profile?.userType === 'SOP3' ||
    (level === UaePassSignatureLevel.Advanced && profile?.userType === 'SOP2');
  return eligibleType && typeof profile.uuid === 'string' &&
    profile.uuid.trim() !== '' && normalizeSignerIdn(profile.idn) !== undefined;
}

/** Maps a job state to the status reported to the Flutter example. */
export function appStatus(job) {
  switch (job.state) {
    case 'starting':
    case 'approved': return 'processing';
    case 'awaiting': return 'pending';
    case 'signed':
    case 'canceled': return job.state;
    default: return 'failed';
  }
}

async function writeSignedPdf(directory, pdf) {
  const path = join(directory, nonce() + '.pdf');
  const file = await open(path, 'wx', 0o600);
  try {
    try {
      await file.writeFile(pdf);
      await file.sync();
    } finally {
      await file.close();
    }
    return path;
  } catch (error) {
    await rm(path, { force: true }).catch(() => {});
    throw error;
  }
}

// Provider statuses that mean the process was never created.
const rejectedBeforeCreation = new Set([400, 403, 413, 415, 422]);

export function createSigningJobs({ createSigningClient, validationClient, pdf, directory }) {
  /** Deletes the provider copy of the process. Leaves `cleanupPending` set on failure. */
  async function cleanup(job) {
    try {
      await job.signingClient.deleteProcess(job.process.processId);
    } catch (error) {
      // A previous attempt may have succeeded before the response was lost.
      if (error?.operation !== 'delete' || error.status !== 404) return;
    }
    job.cleanupPending = false;
    job.signingClient = undefined;
  }

  async function finalize(owner, job) {
    try {
      const signed = await job.signingClient.downloadSignedPdf(job.process.documentId);
      const expectedIdn = owner.profile.idn;
      const { pdf: finalizedPdf } = await validationClient.finalizeSignedPdf(signed, {
        expectedSignatureFieldName: sampleDocument.signatureField.name,
        matchSigner: (signerSubject) => matchesSignerIdn(signerSubject, expectedIdn),
      });
      job.pdfPath = await writeSignedPdf(directory, finalizedPdf);
      job.finalizationFailed = false;
      job.state = 'signed';
      job.cleanupPending = true;
      return true;
    } catch (error) {
      if (error instanceof UaePassSigningValidationError &&
          (error.code === 'signer_unverified' || error.code === 'verification_failed')) {
        job.state = error.code === 'signer_unverified' ? 'signer-unverified' : 'signature-unverified';
        job.signingClient = undefined;
      } else {
        job.finalizationFailed = true;
      }
      return false;
    }
  }

  /** Advances the owner's job as far as the provider allows. Concurrent calls are coalesced. */
  async function complete(owner) {
    const job = owner?.job;
    if (!job?.process || job.busy) return;
    job.busy = true;
    try {
      if (job.state === 'awaiting') {
        let result;
        try {
          result = await job.signingClient.getProcessResult(job.process.processId);
        } catch {
          job.resultUnavailable = true;
          return;
        }
        job.resultUnavailable = false;
        if (result.status !== 'finished') {
          job.state = result.status === 'canceled' ? 'canceled' : 'failed';
          job.signingClient = undefined;
          return;
        }
        job.state = 'approved';
      }
      if (job.state === 'approved' && !await finalize(owner, job)) return;
      if (job.cleanupPending) await cleanup(job);
    } finally {
      job.busy = false;
    }
  }

  /** Creates a provider signing process unless the owner already has a live job. */
  async function start(owner, surface, id = nonce()) {
    const current = owner.job;
    if (current && current.state !== 'start-failed' && current.state !== 'canceled') return current;

    const job = { id, surface, state: 'starting', busy: true };
    owner.job = job;
    try {
      job.signingClient = createSigningClient();
      job.process = await job.signingClient.createProcess({
        ...sampleDocument,
        pdf,
        locale: owner.locale,
        ...(owner.signatureLevel ? { signatureLevel: owner.signatureLevel } : {}),
      });
      job.state = 'awaiting';
    } catch (error) {
      const neverCreated = error?.operation === 'token' || error?.code === 'invalid_token' ||
        (error?.code === 'rejected' && rejectedBeforeCreation.has(error.status));
      job.state = neverCreated ? 'start-failed' : 'start-uncertain';
      job.signingClient = undefined;
    } finally {
      job.busy = false;
    }
    return job;
  }

  return { start, complete, cleanup };
}
