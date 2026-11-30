import { pollButton, pollFields, viewStateField, waitingForm } from '../protocol/signing.js';
import type { ConsentJob } from '../types.js';

// The Advanced consent page polls over JSF partial requests until the phone decides.

export function advancedFields(job: ConsentJob): Record<string, string> {
  return { [waitingForm]: waitingForm, iid: job.interactionId, [viewStateField]: job.viewState };
}

export const pollScript = `
const form = document.getElementById('${waitingForm}');
const submitter = document.getElementById('${pollButton}');
const status = form.querySelector('.pending-status');
const agreement = form.elements.namedItem('phone_agreement');
const approve = form.querySelector('button[value="sign"]');
function updateApproval() {
  approve.disabled = !agreement.checked;
}
agreement.addEventListener('change', updateApproval);
updateApproval();
const fields = new URLSearchParams(${JSON.stringify(pollFields)});
for (const name of ['${waitingForm}', 'iid', '${viewStateField}']) {
  fields.set(name, form.elements.namedItem(name).value);
}
async function poll() {
  try {
    const response = await fetch(form.action, {
      method: 'POST', headers: { 'Faces-Request': 'partial/ajax' }, body: fields,
    });
    if (response.status === 404 || response.status === 409) {
      status.textContent = status.dataset.unavailableMessage;
      agreement.disabled = true;
      for (const button of form.querySelectorAll('button')) button.disabled = true;
      return;
    }
    if (response.ok) {
      const result = new DOMParser().parseFromString(await response.text(), 'text/xml');
      if (result.querySelector('update')?.textContent.includes('data-ready="true"')) {
        form.requestSubmit(submitter);
        return;
      }
    }
  } catch {}
  setTimeout(poll, 700);
}
setTimeout(poll, 150);`;

export function pollResponse(complete: boolean): Response {
  const body = `<?xml version="1.0" encoding="UTF-8"?><partial-response><changes><update id="${pollButton}"><![CDATA[<button type="submit" id="${pollButton}" data-ready="${complete}" hidden></button>]]></update></changes></partial-response>`;
  return new Response(body, { headers: { 'Content-Type': 'text/xml;charset=UTF-8', 'Cache-Control': 'no-store' } });
}
