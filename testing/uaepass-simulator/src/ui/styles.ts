// The simulator's one stylesheet, shared by every page. The page CSP allows inline styles.

export const style = `
  :root {
    color-scheme: light;
    font-family: system-ui, sans-serif;
    color: #263344;
    background: #f5f7f8;
    --muted: #516072;
    --line: #d9e0e4;
    --field-line: #78869a;
    --slate: #53627b;
    --green: #006b53;
    --mint: #e9f5ef;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body { min-height: 100vh; margin: 0; }
  body::before { display: block; height: .375rem; content: ""; background: linear-gradient(90deg, #36ce8e, #1496a5); }
  main { max-width: 36rem; margin: clamp(1rem, 7vh, 5rem) auto; padding: clamp(1.25rem, 4vw, 2.5rem);
    background: #fff; border: 1px solid var(--line); border-radius: 1rem; }
  .page-brand { display: inline-flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin: 0;
    color: var(--green); font-size: .9rem; font-weight: 700; }
  .fingerprint { position: relative; display: block; width: 2rem; height: 2rem; overflow: hidden; }
  .fingerprint img { position: absolute; inset: 50% auto auto 50%; width: 180%; height: auto;
    transform: translate(-50%, -50%); }
  .simulator-label { border-radius: .35rem; padding: .2rem .5rem; color: var(--green);
    background: var(--mint); font-size: .75rem; font-weight: 650; }
  h1 { margin: .7rem 0 1rem; color: #344356; font-size: clamp(1.65rem, 3.4vw, 2.15rem); font-weight: 550; line-height: 1.2; }
  p { line-height: 1.55; }
  label { display: block; margin-bottom: .5rem; font-weight: 650; }
  select, .signing-password-input { min-height: 3.25rem; width: 100%; border: 1px solid var(--field-line); border-radius: .7rem;
    background: #fff; color: inherit; padding: .6rem .85rem; font: inherit; }
  a { color: var(--green); }
  .actions { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1.25rem; }
  button { min-height: 2.75rem; border: 1px solid var(--slate); border-radius: .65rem; background: var(--slate);
    color: #fff; padding: .65rem 1rem; cursor: pointer; font: inherit; font-weight: 650; }
  button[value="cancel"], button.secondary { background: #fff; color: var(--slate); }
  :focus-visible { outline: 3px solid var(--green); outline-offset: 3px; }

  .layout-login { background: #fff; }
  .layout-login main { max-width: 33rem; width: calc(100% - 2.5rem); margin: clamp(2.5rem, 12vh, 7rem) auto;
    padding: 0; border: 0; background: transparent; }
  .layout-login .page-heading { margin-bottom: clamp(1.75rem, 4vw, 2.75rem); text-align: center; }
  .layout-login .page-brand { display: flex; flex-direction: column; gap: .7rem; }
  .layout-login .brand-name, .layout-approval .brand-name { display: none; }
  .layout-login .fingerprint { width: 4.75rem; height: 4.75rem; }
  .layout-login h1 { margin-top: 1.2rem; font-weight: 500; }
  .layout-login select, .layout-login button { min-height: clamp(3.4rem, 5vw, 4.1rem); }
  .layout-login select { padding-inline: 1.1rem; }
  .remember-account { display: flex; align-items: center; gap: .5rem; margin-top: .75rem; font-weight: 500; }
  .layout-login button { width: 100%; font-size: 1.1rem; }
  .login-notice { margin: 0 0 1.25rem; padding: .75rem .9rem; border: 1px solid var(--line);
    border-radius: .65rem; background: #f5f7f8; color: var(--muted); }

  .layout-approval main { max-width: none; margin: 0; padding: 0; border: 0; background: transparent; }
  .layout-approval .page-heading { display: grid; grid-template-columns: auto 1fr auto; align-items: center;
    gap: .75rem 1rem; padding: 1.15rem clamp(1rem, 3vw, 2.5rem); background: #fff; border-bottom: 1px solid var(--line); }
  .layout-approval .page-heading .page-brand { display: contents; }
  .layout-approval .page-heading .fingerprint { grid-column: 1; grid-row: 1; }
  .layout-approval .simulator-label { grid-column: 3; grid-row: 1; justify-self: start; }
  .layout-approval h1 { grid-column: 2; grid-row: 1; margin: 0; font-size: clamp(1.25rem, 3vw, 1.65rem); font-weight: 500; }
  .approval-panel { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) minmax(16rem, 24rem); align-items: center;
    gap: clamp(1.75rem, 6vw, 6rem); max-width: 92rem; margin: clamp(1.25rem, 5vw, 4.5rem) auto;
    width: calc(100% - 2.5rem); padding: clamp(1.25rem, 6vw, 5rem); padding-top: clamp(3.75rem, 6vw, 5rem); background: #fff;
    border: 1px solid var(--line); border-top-color: #abd9c4; border-radius: 1.25rem; }
  .cancel-request { position: absolute; inset-block-start: .6rem; inset-inline-end: .75rem; }
  button.cancel-request[value="cancel"] { border-color: transparent; color: #973b32; }
  .request-details h2 { max-width: 24ch; margin: 1.25rem 0 1.5rem; font-size: clamp(1.5rem, 3vw, 2.4rem);
    line-height: 1.25; font-weight: 500; }
  .request-from { margin: 0; color: var(--muted); }
  .pending-status { display: inline-flex; align-items: center; gap: .6rem; padding: .45rem .7rem; margin: 0;
    border-radius: .4rem; background: var(--mint); color: var(--green); font-size: .9rem; font-weight: 600; }
  .waiting-indicator { flex: 0 0 auto; width: 1rem; height: 1rem; border: .15rem solid #aed7c7;
    border-top-color: var(--green); border-radius: 50%; animation: waiting 1s linear infinite; }
  .phone-controls { width: min(100%, 14.75rem); justify-self: center; }
  .phone-controls h2 { margin: 0 0 .65rem; text-align: center; color: var(--muted); font-size: .875rem; font-weight: 650; }
  .phone-frame { padding: .4rem; border: 1px solid #354742; border-radius: 1.9rem;
    background: #22332f; box-shadow: 0 .65rem 1.35rem #26334420; }
  .phone-screen { display: flex; flex-direction: column; gap: .75rem; min-height: 19.75rem; padding: .75rem;
    border-radius: 1.45rem; background: #edf6f0; }
  .phone-screen::before, .phone-screen::after { content: ""; align-self: center; height: .23rem; border-radius: 1rem; }
  .phone-screen::before { width: 2.2rem; background: #314640; }
  .phone-screen::after { width: 3.5rem; margin-top: auto; background: #849a91; }
  .phone-screen .page-brand { flex-wrap: nowrap; }
  .phone-screen .fingerprint { width: 1.4rem; height: 1.4rem; border-radius: .25rem; }
  .phone-notification { padding: .85rem .7rem .65rem; border: 1px solid #cbded5; border-radius: .8rem; background: #fff; }
  .phone-notification h3 { margin: 0; font-size: 1rem; }
  .phone-notification p { margin: .3rem 0 0; color: var(--muted); overflow-wrap: anywhere; }
  .phone-agreement { margin-top: .75rem; font-size: .9rem; }
  .phone-controls .actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(5.1rem, 1fr)); gap: .45rem; margin-top: .8rem; }
  .phone-controls button { padding-inline: .35rem; border-color: var(--green); background: var(--green); font-size: .9rem; }
  .phone-controls button.secondary { border-color: #d2b1ad; background: #fff; color: #973b32; }

  .layout-signing main { max-width: 46rem; }
  .layout-signing .page-heading { padding-bottom: 1.1rem; border-bottom: 1px solid var(--line); }
  .layout-signing h1 { margin-bottom: 0; }
  .document-link { display: block; margin-block: 1.25rem; padding: .9rem 1rem;
    border: 1px solid var(--line); border-radius: .65rem; overflow-wrap: anywhere; }
  .agreement { display: flex; gap: .6rem; align-items: baseline; font-weight: 500; }
  .agreement input { accent-color: var(--green); }

  @keyframes waiting { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .waiting-indicator { animation: none; } }
  @media (max-width: 44rem) { .approval-panel { grid-template-columns: 1fr; } }
  @media (max-width: 26rem) {
    .layout-approval .page-heading { grid-template-columns: auto 1fr; row-gap: .35rem; }
    .layout-approval .simulator-label { grid-column: 2; grid-row: 2; }
  }
  @media (max-width: 38rem) { .layout-standard main, .layout-signing main { margin-inline: .75rem; } }
`;

export const registrationStyle = `
  .layout-registration main { width: min(66rem, calc(100% - 1.5rem)); max-width: none;
    margin-block: clamp(1rem, 6vh, 4rem); padding: clamp(1rem, 4vw, 2.75rem);
    border-radius: 1.25rem; box-shadow: 0 1rem 3rem #2633440c; }
  .layout-registration h1 { margin: .85rem 0 .6rem; font-size: clamp(1.75rem, 4vw, 2.75rem);
    font-weight: 650; letter-spacing: -.03em; }
  .layout-registration .fingerprint { border-radius: .45rem; }
  .registration-intro { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: .75rem 1.25rem; margin-bottom: 1.5rem; }
  .registration-intro p { margin: 0; color: var(--muted); }
  .registration-action { display: inline-flex; align-items: center; min-height: 2.75rem; padding: .55rem 1rem;
    border-radius: .6rem; background: var(--green); color: white; font-weight: 650; text-decoration: none; }
  .registration-action:hover { background: #005743; }
  .registration-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: 1rem; }
  .registration-card { padding: clamp(.875rem, 2.6vw, 1.4rem); border: 1px solid var(--line);
    border-radius: .9rem; background: #f8faf9; }
  .registration-card h2 { margin: 0 0 1rem; padding-bottom: .75rem; border-bottom: 1px solid var(--line);
    font-size: 1.125rem; font-weight: 650; }
  .registration-card dl { margin: 0; }
  .registration-card dt { color: var(--muted); font-size: .8rem; font-weight: 650; }
  .registration-card dd { margin: .35rem 0 .8rem; }
  .registration-card dd:last-child { margin-bottom: 0; }
  .registration-card code { display: block; padding: .48rem .65rem; border: 1px solid var(--line);
    border-radius: .45rem; background: #fff; color: #283b37; line-height: 1.5; overflow-wrap: anywhere; }
  .registration-note { margin: 1.15rem 0 0; color: var(--muted); font-size: .875rem; }
  @media (max-width: 44rem) {
    .layout-registration main { margin-block: 1rem; }
    .registration-grid { grid-template-columns: minmax(0, 1fr); }
    .registration-card code { font-size: .75rem; }
  }
`;
