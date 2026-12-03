import test from 'node:test';
import assert from 'node:assert/strict';
import { documentExpiry } from '../src/document-expiry.js';
import { calendarEntries, reminderDue } from '../src/model.js';

test('expiry is not issue date; the existing reminder clamps across unequal calendar months', () => {
  const expiry = documentExpiry([{page:2,text:'Arztzeugnis\nAusgestellt am 01.02.2027. Gültig bis 31.03.2027.'}]);
  assert.equal(expiry.section,'Arztzeugnisse');
  assert.equal(expiry.date,'2027-03-31');
  assert.equal(expiry.evidence[0].page,2);
  const [entry] = calendarEntries([{id:'test',section:expiry.section,fields:{validUntil:expiry.date,expiryReminder:'month'}}]);
  assert.equal(entry.reminderDate,'2027-02-28');
  assert.equal(reminderDue(entry,'2027-02-27'),false);
  assert.equal(reminderDue(entry,'2027-02-28'),true);
});

test('unknown document types are not assumed and appointments are not expiry', () => {
  assert.equal(documentExpiry([{text:'Bescheinigung gültig bis 31.01.2027.'}]).section,'');
  assert.equal(documentExpiry([{text:'Gespräch am 31.01.2027 von 10:00 bis 11:00 Uhr.'}]),null);
});

test('conflicting, yearless, negated and incompletely read expiries are not prefilled', () => {
  for (const text of ['Rezept gültig bis 31.01.', 'Nicht gültig bis 31.01.2027',
    'Gültig bis 31.01.2027 oder 01.02.2027', 'Gültig bis 31.01.2027\nGültig bis 02.02.2027']) {
    assert.equal(documentExpiry([{text}]).date,'',text);
  }
  const guess=documentExpiry([{text:'Gültig bis 31.01.2027'}],{coverage:{total:2,inspected:2,emptyPages:[2],failedPages:[],truncatedPages:[]}});
  assert.equal(guess.date,'');
  assert.equal(guess.incomplete,true);
});

test('expiry alternatives are checked within an explicitly separate clause', () => {
  assert.equal(documentExpiry([{text:'Gültig bis 31.01.2027; Termin am 15.01.2027 oder 16.01.2027.'}]).date,'2027-01-31');
  assert.equal(documentExpiry([{text:'Gültig bis 31.01.2027 Termin am 15.01.2027.'}]).date,'');
});
