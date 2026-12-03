import { readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';

const expiryMarker = /\b(?:g[üu]ltig\s+bis(?:\s+(?:einschliesslich|einschließlich|zum|am))?|g[üu]ltigkeitsende|ablaufdatum)\s*[:–-]?\s*/giu;
const typeCertificate = /(?<!\p{L})(?:arztzeugnis|ärztliche(?:[snr])?\s+(?:bescheinigung|attest)|arbeitsunfähigkeitsbescheinigung)\b/iu;
const typePrescription = /(?<!\p{L})(?:arztrezept|dauerrezept|rezept|ärztliche\s+verordnung)\b/iu;
// Explicit form separators preserve dots inside Swiss dates and leave ambiguous prose together.
export const expiryClauses = line => String(line ?? '').split(/\s*[;|]\s*/u).map(x=>x.trim()).filter(Boolean);
export const hasExpiryMarker = value => [...String(value ?? '').matchAll(expiryMarker)].length > 0;

const uncertain = /\b(?:nicht|ungültig|ersetzt|widerrufen|gegenstandslos|voraussichtlich|oder|entwurf)\b/iu;

export function documentExpiry(pages, { filename = '', reference, coverage } = {}) {
  const matches = [];
  for (const { page, text } of pages) {
    for (const raw of String(text ?? '').split('\n')) {
      const line = raw.trim();
      for (const clause of expiryClauses(line)) for (const marker of clause.matchAll(expiryMarker)) {
        const tail = clause.slice(marker.index + marker[0].length);
        const dates = readDates(tail, reference);
        const [hit] = dates;
        const offset = line.indexOf(clause) + marker.index;
        matches.push({ page, evidence: line.slice(Math.max(0, offset - 100), offset + marker[0].length + 260),
          date: dates.length === 1 && hit.index === 0 && hit.explicitYear && !uncertain.test(clause) ? hit.date : '' });
      }
    }
  }
  if (!matches.length) return null;
  const text = filename.replace(/[_-]/g,' ') + '\n' + pages.map(p=>p.text).join('\n');
  const cert = typeCertificate.test(text);
  const rx = typePrescription.test(text);
  const incomplete = coverage && (coverage.total > coverage.inspected || coverage.emptyPages.length ||
    coverage.failedPages.length || coverage.truncatedPages.length);
  const dates = new Set(matches.map(hit => hit.date));
  return { section: cert !== rx ? cert ? 'Arztzeugnisse' : 'Rezepte' : '',
    date: !incomplete && dates.size === 1 ? matches[0].date : '',
    evidence: matches.slice(0,8), incomplete: Boolean(incomplete) };
}

export async function selectedPdfText(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('PDF zu gross für die Texterkennung.');
  const { pdfEvidence } = await import('./document-pdf.js');
  return pdfEvidence(file);
}
