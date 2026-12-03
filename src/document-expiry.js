import { readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';

const expiryMarker = /\b(?:g[üu]ltig\s+bis(?:\s+(?:einschliesslich|einschließlich|zum|am))?|g[üu]ltigkeitsende|ablaufdatum)\s*[:–-]?\s*/giu;
const typeCertificate = /(?<!\p{L})(?:arztzeugnis|ärztliche(?:[snr])?\s+(?:bescheinigung|attest)|arbeitsunfähigkeitsbescheinigung)\b/iu;
const typePrescription = /(?<!\p{L})(?:arztrezept|dauerrezept|rezept|ärztliche\s+verordnung)\b/iu;
const uncertain = /\b(?:nicht|ungültig|ersetzt|widerrufen|gegenstandslos|voraussichtlich|oder|entwurf)\b/iu;

export function documentExpiry(pages, { filename = '', reference, coverage } = {}) {
  const lines = [];
  const matches = [];
  for (const { page, text } of pages) {
    for (const raw of String(text ?? '').split('\n')) {
      const line = raw.trim();
      for (const marker of line.matchAll(expiryMarker)) {
        const tail = line.slice(marker.index + marker[0].length);
        const hit = readDates(tail, reference).find(item => item.index === 0 && item.explicitYear);
        matches.push({ page, evidence: line.slice(Math.max(0, marker.index - 100), marker.index + marker[0].length + 120),
          date: hit && !uncertain.test(line) ? hit.date : '' });
        lines.push(line);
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
    evidence: matches.slice(0,8), lines, incomplete: Boolean(incomplete) };
}

export async function selectedPdfText(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('PDF zu gross für die Texterkennung.');
  const { pdfEvidence } = await import('./document-pdf.js');
  return pdfEvidence(file);
}
