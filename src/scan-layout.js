import { detectShifts, readDates, readTimeRanges } from '../supabase/functions/lifecase-connect/appointment-intake.js';

const letters = value => value.toLocaleLowerCase('de-CH').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^\p{L}]+/gu, ' ').trim();
const matchesName = (line, name) => {
  const person = letters(line).split(' ');
  const wanted = letters(name).split(' ').filter(Boolean);
  return wanted.length > 0 && wanted.every(word => person.includes(word));
};

export function linesFromWords(blocks) {
  const words = (blocks ?? []).flatMap(block => block.paragraphs ?? []).flatMap(paragraph => paragraph.lines ?? [])
    .flatMap(line => line.words ?? []).filter(word => word.text?.trim() && word.bbox);
  const medianHeight = words.map(word => word.bbox.y1 - word.bbox.y0).sort((a, b) => a - b)[Math.floor(words.length / 2)] || 20;
  const rows = [];
  for (const word of [...words].sort((a, b) => a.bbox.y1 - b.bbox.y1 || a.bbox.x0 - b.bbox.x0)) {
    const middle = (word.bbox.y0 + word.bbox.y1) / 2;
    const row = rows.find(line => Math.abs(line.y - middle) <= medianHeight * 0.65);
    if (row) row.words.push(word);
    else rows.push({ y: middle, words: [word] });
  }
  return rows.map(row => {
    let text = '';
    const offsets = row.words.sort((a, b) => a.bbox.x0 - b.bbox.x0).map(word => {
      const part = { index: text.length, x: word.bbox.x0 };
      text += word.text.trim() + ' ';
      return part;
    });
    return { text: text.trim(), offsets };
  });
}

export function planCandidates(result, reference, { team = false, employee = '', issues = [], inspectCells = () => {} } = {}) {
  const lines = result.lines ?? [];
  if (team && !letters(employee)) return [];
  const matchedRows = lines.filter(line => !team || matchesName(line.text, employee));
  const headings = lines.map((line, index) => ({ index, line, dates:readDates(line.text,reference).filter(date=>!readTimeRanges(line.text).some(range=>range.index===date.index)) }))
    .filter(item => item.dates.length >= 2);
  const output = [];
  for (const line of matchedRows) {
    const index = lines.indexOf(line);
    const header = headings.filter(item => item.index < index).at(-1);
    if (!header) { if(team) issues.push({line:line.text.slice(0,400),reason:'Datumsspalten fehlen.'}); continue; }
    const shifts = readTimeRanges(line.text);
    if (!shifts.length) continue;
    const at = (row, index) => [...row.offsets].reverse().find(token => token.index <= index)?.x ?? 0;
    const columns = header.dates.map(date => ({ date: date.date, x: at(header.line, date.index) }));
    if (new Set(columns.map(col => col.x)).size !== columns.length) { if(team) issues.push({line:line.text.slice(0,400),reason:'Datumsspalten überlagern sich.'}); continue; }
    const spacing=Math.min(...columns.slice(1).map((col,i)=>Math.abs(col.x-columns[i].x)));
    function columnAt(x) {
      const nearest=[...columns].sort((a,b)=>Math.abs(a.x-x)-Math.abs(b.x-x));
      const distance=Math.abs(nearest[0].x-x);
      return distance<spacing*0.45 && Math.abs(nearest[1].x-x)-distance>spacing*0.1 ? nearest[0] : null;
    }
    // OCR starts are only evidence for a column if its proximity is clearly
    // unique. Preserve cell labels instead of treating a whole team row as work.
    const cells=new Map(columns.map(col=>[col.date,[]]));
    const unmapped=[];
    const tokens=[...line.offsets].sort((a,b)=>a.index-b.index);
    tokens.forEach((token,i)=>{
      const value=line.text.slice(token.index,tokens[i+1]?.index).trim();
      const column=columnAt(token.x);
      if(column)cells.get(column.date).push(value);
      else if(value)unmapped.push(value);
    });
    const cellText=new Map([...cells].map(([date,words])=>[date,words.join(' ')]));
    if(team)inspectCells({cells:[...cellText.values()],unmapped:unmapped.join(' '),line:line.text});
    shifts.forEach(shift=>{
      const column=columnAt(at(line,shift.index));
      if(column)output.push({...shift,date:column.date,evidence:line.text.slice(0,400),cellEvidence:cellText.get(column.date)||''});
      else if(team)issues.push({line:line.text.slice(0,400),reason:'Uhrzeit liegt zwischen Datumsspalten – bitte selbst zuordnen.'});
    });
  }
  if (team && !output.length) {
    // A team roster is only inferred from an identified row under a date header.
    // Values from another employee's row must not be assigned by document order.
    return [];
  }
  if (!team) output.push(...detectShifts(result.text, reference));
  return [...new Map(output.map(row => [row.date + '|' + row.time + '|' + row.endTime, row])).values()].slice(0, 31);
}
