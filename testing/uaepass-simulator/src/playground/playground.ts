import type { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { personas } from '../personas.js';
import { lookup, mediaType, redirect, singleValue } from '../shared/http.js';
import { createRouter } from '../shared/router.js';
import { html, joinHtml, noHtml } from '../ui/html.js';
import { page } from '../ui/page.js';
import type { AuthRegistration, FaceRegistration, SigningRegistration, UaePassSimulator } from '../index.js';
import type { Persona, Profile, SigningLevel } from '../types.js';
import { createPlaygroundClient, type StartedSigning } from './client.js';

// A small relying-party app on the standalone origin that exercises sign-in, face verification and signing end to end.

export const playgroundPath = '/playground';
export const authCallback = `${playgroundPath}/auth/callback`;
export const faceCallback = `${playgroundPath}/face/callback`;
export const signingCallback = `${playgroundPath}/signing/finish`;
const cookieName = 'uaepass_playground';
const levels: Record<SigningLevel, string> = { qualified: 'Qualified', advanced: 'Advanced' };

/**
 * The playground's own record of one signing request. Each step replaces the record,
 * so a job carries the simulator's process details from the moment it accepts the request.
 */
type PlaygroundJob =
  | { status: 'starting' }
  | { status: 'failed' }
  | (StartedSigning & { status: 'pending' | 'processing' | 'canceled' | 'failed' })
  | (StartedSigning & { status: 'finished'; pdf: Buffer });

type JobStage = PlaygroundJob['status'];

/** A browser that is signing in, or one that has signed in. */
type PlaygroundSession =
  | { state?: string; profile?: undefined; persona?: undefined; job?: undefined }
  | { state?: undefined; profile: Profile; persona: Persona; faceState?: string; faceResult?: string; job?: PlaygroundJob };

type PlaygroundHandler = (
  request: Request, url: URL, session: PlaygroundSession | undefined, id: string | undefined,
) => Response | Promise<Response>;

export interface PlaygroundOptions {
  origin: string;
  auth: AuthRegistration;
  face: FaceRegistration | undefined;
  signing: SigningRegistration;
  simulator: Pick<UaePassSimulator, 'handle'>;
  appCallbacks: {
    faceVerification?: Pick<FaceRegistration, 'redirectUri'>;
    auth: Pick<AuthRegistration, 'redirectUri' | 'logoutRedirectUri'>;
    signing: Pick<SigningRegistration, 'finishCallbackUrl'>;
  };
}

const jobMessages: Record<JobStage, string> = {
  starting: 'Starting the signing request.',
  pending: 'Waiting for signing approval.',
  processing: 'Verifying the simulated PDF.',
  finished: 'Simulated PDF verified.',
  canceled: 'Signing was canceled.',
  failed: 'The simulated PDF could not be verified.',
};

function cookie(id: string, clear = false) {
  return `${cookieName}=${id}; Path=/; HttpOnly; SameSite=Lax${clear ? '; Max-Age=0' : ''}`;
}

function pdfResponse(pdf: Buffer, disposition: string) {
  return new Response(pdf, { headers: {
    'Content-Type': 'application/pdf', 'Content-Disposition': disposition, 'Cache-Control': 'no-store',
  } });
}

export function createPlayground({ origin, auth, face, signing, simulator, appCallbacks }: PlaygroundOptions) {
  const client = createPlaygroundClient({ origin, auth, signing, simulator });
  const sessions = new Map<string, PlaygroundSession>();
  const home = (sessionCookie?: string) => redirect(origin + playgroundPath, {}, sessionCookie);
  const message = (text: string) => html`<p role="status">${text}</p>`;

  const showRegistration = () => page('Local app setup', html`
<div class="registration-intro">
  <p>Use these synthetic credentials and exact callback URLs in your local app.</p>
  <a class="registration-action" href="${playgroundPath}">Open playground</a>
</div>
<div class="registration-grid">
  <section class="registration-card" aria-labelledby="auth-registration">
    <h2 id="auth-registration">Sign-in and logout</h2>
    <dl>
      <dt>Client ID</dt><dd><code>${auth.clientId}</code></dd>
      <dt>Client secret</dt><dd><code>${auth.clientSecret}</code></dd>
      <dt>Sign-in callback</dt><dd><code>${appCallbacks.auth.redirectUri}</code></dd>
      <dt>Logout callback</dt><dd><code>${appCallbacks.auth.logoutRedirectUri}</code></dd>
    </dl>
  </section>
  ${face && appCallbacks.faceVerification ? html`<section class="registration-card" aria-labelledby="face-registration">
    <h2 id="face-registration">Face verification</h2>
    <dl>
      <dt>Client ID</dt><dd><code>${face.clientId}</code></dd>
      <dt>Client secret</dt><dd><code>${face.clientSecret}</code></dd>
      <dt>Face callback</dt><dd><code>${appCallbacks.faceVerification.redirectUri}</code></dd>
    </dl>
  </section>` : noHtml}
  <section class="registration-card" aria-labelledby="signing-registration">
    <h2 id="signing-registration">Signing</h2>
    <dl>
      <dt>Client ID</dt><dd><code>${signing.clientId}</code></dd>
      <dt>Client secret</dt><dd><code>${signing.clientSecret}</code></dd>
      <dt>Signing completion callback</dt><dd><code>${appCallbacks.signing.finishCallbackUrl}</code></dd>
    </dl>
  </section>
</div>
<p class="registration-note">Your app serves these callback routes. To register different URLs, start with <code>--config registration.json</code>.</p>`,
  'registration');

  const showHome: PlaygroundHandler = (_request, _url, session, id) => {
    if (!session?.profile) return startSignIn(id);

    const { job, persona, profile } = session;
    const busy = job && ['starting', 'pending', 'processing'].includes(job.status);
    let signing = html`<p>This account can sign in. Choose a signing-capable account to sign a PDF.</p>`;
    if (persona.signingLevels.length > 0 && !busy) {
      const buttons = joinHtml(persona.signingLevels.map((level) =>
        html`<button name="level" value="${level}">${levels[level]} signing</button>`));
      signing = html`<p><a href="/playground/sample.pdf" target="_blank" rel="noopener">Open the sample PDF</a></p>
<form class="actions" method="post" action="/playground/sign">${buttons}</form>`;
    }

    const resume = job?.status === 'pending'
      ? html`<p><a href="${job.approval}">Return to signing approval</a></p>` : noHtml;
    const download = job?.status === 'finished'
      ? html`<p><a href="/playground/download.pdf">Download the simulated PDF</a></p>` : noHtml;
    const name = profile.fullnameEN ?? `${profile.firstnameEN} ${profile.lastnameEN}`;
    const verification = face ? html`<h2>Face verification</h2>
${session.faceResult ? message(session.faceResult) : noHtml}
${profile.idn ? html`<form class="actions" method="post" action="/playground/face"><button>Verify face</button></form>`
    : html`<p>Choose a synthetic account with an Emirates ID to verify a face.</p>`}` : noHtml;
    return page('Playground', html`<p>Signed in as <strong>${name}</strong> (${persona.label}).</p>
${verification}
<h2>Document signing</h2>
${job ? message(jobMessages[job.status]) : noHtml}${resume}${download}${busy ? noHtml : signing}
<form class="actions" method="post" action="/playground/sign-out"><button>Sign out</button></form>`);
  };

  function startSignIn(id: string | undefined, notice?: 'canceled' | 'failed') {
    if (id !== undefined) sessions.delete(id);
    const nextId = randomUUID();
    const state = randomUUID();
    sessions.set(nextId, { state });
    return redirect(client.authorize(state), notice ? { notice } : {}, cookie(nextId));
  }

  const finishSignIn: PlaygroundHandler = async (_request, url, session, id) => {
    if (!session?.state || singleValue(url.searchParams, 'state') !== session.state) {
      return new Response('Sign-in could not be correlated. Open the playground again to sign in.', { status: 400 });
    }
    delete session.state;
    const code = singleValue(url.searchParams, 'code');
    const error = singleValue(url.searchParams, 'error');
    if (!code || error) {
      return startSignIn(id, error === 'access_denied' || error === 'cancelledOnApp' ? 'canceled' : 'failed');
    }

    try {
      const profile = await client.exchange(code);
      if (lookup(sessions, id) !== session) return home();
      const persona = [...personas.values()].find(({ profile: candidate }) => candidate.uuid === profile.uuid);
      if (!persona) return startSignIn(id, 'failed');
      if (id !== undefined) sessions.delete(id);
      const nextId = randomUUID();
      sessions.set(nextId, { profile, persona });
      return home(cookie(nextId));
    } catch {
      if (lookup(sessions, id) !== session) return home();
      return startSignIn(id, 'failed');
    }
  };

  const verifyFace: PlaygroundHandler = (_request, _url, session) => {
    if (!face || !session?.profile?.idn) return new Response(null, { status: 403 });
    session.faceState = randomUUID();
    delete session.faceResult;
    return redirect(client.authorize(session.faceState, face, session.profile.idn));
  };

  const finishFace: PlaygroundHandler = async (_request, url, session) => {
    const params = url.searchParams;
    if (!face || !session?.profile?.idn || !session.faceState || singleValue(params, 'state') !== session.faceState) {
      return new Response('Face verification could not be correlated.', { status: 400 });
    }
    delete session.faceState;
    const code = singleValue(params, 'code');
    session.faceResult = 'Face verification failed.';
    if (!params.has('code') && singleValue(params, 'error') === 'access_denied') {
      session.faceResult = 'Face verification was canceled.';
    } else if (code && !params.has('error')) {
      const profile = await client.exchange(code, face).catch(() => undefined);
      if (profile?.idn === session.profile.idn) session.faceResult = 'Face verification succeeded.';
    }
    return home();
  };

  const sign: PlaygroundHandler = async (request, _url, session, id) => {
    if (!session?.profile) return home();
    if (mediaType(request) !== 'application/x-www-form-urlencoded') {
      return new Response('Use a form to choose a signing level.', { status: 415 });
    }
    const requested = singleValue(await request.formData(), 'level');
    const level = session.persona.signingLevels.find((available) => available === requested);
    if (lookup(sessions, id) !== session || !level) {
      return new Response('Choose a signing level available to this account.', { status: 403 });
    }
    if (session.job?.status === 'pending') return redirect(session.job.approval);
    if (session.job?.status === 'starting' || session.job?.status === 'processing') return home();

    session.job = { status: 'starting' };
    try {
      const started = await client.startSigning(level);
      session.job = { ...started, status: 'pending' };
      return redirect(started.approval);
    } catch {
      session.job = { status: 'failed' };
      return home();
    }
  };

  const finishSigning: PlaygroundHandler = async (_request, url, session) => {
    const job = session?.job;
    const processId = job && 'id' in job ? job.id : undefined;
    if (!session?.profile || !job || !processId || singleValue(url.searchParams, 'signer_process_id') !== processId) {
      return new Response('Signing could not be correlated.', { status: 400 });
    }
    if (job.status !== 'pending') return home();
    session.job = { ...job, status: 'processing' };
    try {
      const result = await client.finishSigning(job, session.profile.idn);
      session.job = result.status === 'finished' ? { ...job, status: 'finished', pdf: result.pdf } : { ...job, status: result.status };
    } catch {
      session.job = { ...job, status: 'failed' };
    }
    return home();
  };

  const signOut: PlaygroundHandler = async (_request, _url, session, id) => {
    if (session?.job?.status === 'starting' || session?.job?.status === 'processing') return home();
    if (id !== undefined) sessions.delete(id);
    if (session?.job?.status === 'pending') await client.deleteSigning(session.job.id).catch(() => {});
    return redirect(client.logout(), {}, cookie('', true));
  };

  const routes = createRouter<PlaygroundHandler>([
    ['GET /', showRegistration],
    [`GET ${playgroundPath}`, showHome],
    [`GET ${authCallback}`, finishSignIn],
    ['GET /playground/sample.pdf', () => pdfResponse(client.sample, 'inline')],
    ['POST /playground/face', verifyFace],
    [`GET ${faceCallback}`, finishFace],
    ['POST /playground/sign', sign],
    [`GET ${signingCallback}`, finishSigning],
    ['GET /playground/download.pdf', (_request, _url, session) => session?.job?.status === 'finished'
      ? pdfResponse(session.job.pdf, 'attachment; filename="simulated-signed.pdf"')
      : new Response(null, { status: 404 })],
    ['POST /playground/sign-out', signOut],
  ]);

  return (request: Request, url: URL) => {
    const route = routes(`${request.method} ${url.pathname}`);
    const id = request.headers.get('Cookie')?.match(/(?:^|;\s*)uaepass_playground=([a-f0-9-]+)(?:;|$)/)?.[1];
    return route?.handler(request, url, lookup(sessions, id), id);
  };
}
