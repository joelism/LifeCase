import test from 'node:test';
import assert from 'node:assert/strict';
import { briefingSnapshot, makeDailyBriefing } from '../src/daily-briefing.js';

function fixture(override) {
  let ms=Date.parse('2026-12-03T19:00:00Z'), owner='owner-a', epoch=1, draws=0;
  const calls=[];
  const model=makeDailyBriefing({owner:()=>owner,epoch:()=>epoch,view:()=>'Tagesbrief',render:()=>{draws++}},{
    now:()=>ms,request:async facts=>{
      calls.push(facts);
      return override ? override(facts) : {action:'briefing',text:'Zusammenfassung '+facts.suggestions,help:''};
    },
  });
  return {model,calls,snapshot:n=>briefingSnapshot([],[],n,new Date(ms)),
    travel:ts=>{ms=typeof ts==='number'?ms+ts:Date.parse(ts)},signIn:next=>{owner=next;epoch++},
    get draws(){return draws}};
}

test('successful A → B → A uses two proxy calls and local counts stay available while loading',async ()=>{
  const f=fixture(), A=f.snapshot(0),B=f.snapshot(1);
  const pending=f.model.refresh(A);
  assert.match(f.model.view(A),/Heute &amp; morgen/);
  await f.model.refresh(A);
  await pending;
  await f.model.refresh(B);
  assert.match(f.model.view(B),/Zusammenfassung 1/);
  assert.doesNotMatch(f.model.view(B),/Zusammenfassung 0/);
  assert.match(f.model.view(A),/Zusammenfassung 0/);
  await f.model.refresh(A);
  assert.deepEqual(f.calls.map(x=>x.suggestions),[0,1]);
});

test('responses from before sign-out are not retained even if the same owner signs back in',async ()=>{
  let resolveOld;
  const f=fixture(()=>new Promise(resolve=>{resolveOld=resolve}));
  const A=f.snapshot(0), pending=f.model.refresh(A);
  f.signIn(null);
  f.model.reset();
  f.signIn('owner-a');
  resolveOld({action:'briefing',text:'Alter Überblick'});
  await pending;
  assert.equal(f.draws,0);
  assert.doesNotMatch(f.model.view(A),/Alter Überblick/);
});

test('Zurich midnight and another account invalidate successful entries',async ()=>{
  const f=fixture();
  const A=f.snapshot(0);
  await f.model.refresh(A);
  f.signIn('owner-b');
  assert.doesNotMatch(f.model.view(A),/Zusammenfassung 0/);
  await f.model.refresh(A);
  f.travel('2026-12-03T23:01:00Z');
  assert.doesNotMatch(f.model.view(A),/Zusammenfassung 0/);
  await f.model.refresh(A);
  const next=f.snapshot(0);
  await f.model.refresh(next);
  assert.deepEqual(f.calls.map(x=>x.day),['2026-12-03','2026-12-03','2026-12-04']);
});

test('failures leave local actions available and retry after a five-minute cooldown',async ()=>{
  let fail=true;
  const f=fixture(()=>{if(fail) throw Error('fixture'); return {action:'briefing',text:'Neuer Versuch'};});
  const A=f.snapshot(1);
  await f.model.refresh(A);
  assert.match(f.model.view(A),/Terminvorschläge prüfen/);
  assert.match(f.model.view(A),/Heute &amp; morgen/);
  await f.model.refresh(A);
  assert.equal(f.calls.length,1);
  fail=false;
  f.travel(300_001);
  await f.model.refresh(A);
  assert.equal(f.calls.length,2);
  assert.match(f.model.view(A),/Neuer Versuch/);
});

test('the active session holds at most eight recent fact signatures',async ()=>{
  const f=fixture();
  for(let n=0;n<9;n++) await f.model.refresh(f.snapshot(n));
  await f.model.refresh(f.snapshot(8));
  assert.equal(f.calls.length,9);
  await f.model.refresh(f.snapshot(0));
  assert.equal(f.calls.length,10);
});
