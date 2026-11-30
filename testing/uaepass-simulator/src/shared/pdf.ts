import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

const pdfHeader = Buffer.from('%PDF-');

export function hasPdfCrossReference(pdf: Buffer): boolean {
  if (!pdf.subarray(0, pdfHeader.length).equals(pdfHeader)) return false;
  const marker = pdf.lastIndexOf('startxref');
  if (marker === -1) return false;
  // Staging can sign a PDF without the final %%EOF when startxref still points to its cross-reference section.
  const offset = Number(/^startxref\s+(\d+)(?=\s|$)/.exec(pdf.toString('latin1', marker))?.[1]);
  if (!(offset > 0 && offset < marker)) return false;

  if (/^xref\s/.test(pdf.toString('latin1', offset, offset + 5))) return true;
  const section = pdf.toString('latin1', offset, marker);
  const dictionary = /^\d+\s+\d+\s+obj\s*<<([\s\S]*?)>>\s*stream[\r\n]/.exec(section)?.[1];
  return /\/Type\s*\/XRef\b/.test(dictionary ?? '');
}

export function simulatedPdf(stage: string, processId: string, { signaturePlaceholder }: { signaturePlaceholder?: string } = {}): Buffer {
  const content = `BT /F1 24 Tf 72 682 Td (Simulated ${stage} PDF) Tj
0 -38 Td /F1 12 Tf (Synthetic output from the UAE PASS Simulator.) Tj
0 -22 Td (Process ${processId}) Tj ET
`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${signaturePlaceholder === undefined ? '' : ' /AcroForm << /Fields [6 0 R] /SigFlags 1 >>'} >>`,
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R${signaturePlaceholder === undefined ? '' : ' /Annots [6 0 R]'} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
  ];
  if (signaturePlaceholder !== undefined) {
    const fieldName = Buffer.from('\ufeff' + signaturePlaceholder, 'utf16le').swap16().toString('hex');
    objects.push(
      `<< /Type /Annot /Subtype /Widget /FT /Sig /T <${fieldName}> /Rect [0 0 0 0] /P 3 0 R /V 7 0 R >>`,
      '<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 0 0 0] /Contents <00000000> >>',
    );
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const crossReference = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`;
  pdf += `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${crossReference}\n%%EOF\n`;
  return Buffer.from(pdf);
}

/** Identifies a PDF by content, so a signed copy can be recognised after its process is deleted. */
export function pdfKey(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
