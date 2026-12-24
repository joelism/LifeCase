import { db, get, message, userError } from './backend.js';
import { closeDialog, errorAt, openDialog } from './editor.js';
import { mailActionDate, mailActionFields, mailActionSeed, mailActionTiming, matchingOpenTasks } from './mail-action-model.js';
import { nameOf, showDate, showTimestamp, today } from './model.js';
import { button, esc, options, empty } from './ui.js';
import { panel } from './views.js';

const table='lifecase_mail_actions';
const select='id,provider,action_kind,action_label,sender_label,subject,evidence,received_at,due_on,status';
function errorMessage(error) {
  if (/23505/.test(String(error?.code)) || /duplicate|bereits.*aufgabe|aufgabe.*(?:besteht|bereits vorhanden)|frist.*bereits vorhanden|doppel/i.test(String(error?.message))) {
    return userError('Eine passende Aufgabe ist bereits vorhanden. Prüfe den Kalender und markiere diesen Vorschlag bei Bedarf als erledigt.');
  }
  if (/nicht mehr offen|bereits bearbeitet|already.*processed|already.*decided|stale/i.test(String(error?.message))) {
    return userError('Dieser Vorschlag wurde bereits bearbeitet. Aktualisiere die Ansicht.');
  }
  return error;
}

export function makeMailActions(ctx) {
  let rows=[], busy=false, error='', fetched=0, serial=0, requestVersion=0, available=false;
  const pending=new Set();
  function draw(){ if(['Entscheidungen','Übersicht','Tagesbrief'].includes(ctx.view())) ctx.render(); }
  function reset(){ rows=[]; busy=false; error=''; fetched=0; serial++; requestVersion++; available=false;pending.clear(); }
  async function load(force=false){
    if (busy || (!force && Date.now()-fetched<60000)) return;
    const token=serial, epoch=ctx.epoch(), request=++requestVersion;
    busy=true; draw();
    try{
      const next=get(await db.from(table).select(select).eq('status','open').order('due_on',{ nullsFirst:false }).order('id').limit(50));
      if(token!==serial || epoch!==ctx.epoch() || request!==requestVersion) return;
      rows=(next ?? []).filter(row=>row?.id && row.status==='open' && ['submit','reply'].includes(row.action_kind));
      available=true; error=''; fetched=Date.now();
      return true;
    }catch(ex){
      if(token!==serial || epoch!==ctx.epoch() || request!==requestVersion) return;
      // An older backend may not expose the lane yet. Don't claim it's empty.
      fetched=Date.now();
      if(ex.code==='PGRST205' || ex.code==='42P01'){available=false; error='';}
      else {error=message(ex); available=true;}
      return false;
    }finally{
      if(token===serial && epoch===ctx.epoch() && request===requestVersion){busy=false;draw();}
    }
  }
  function source(row){
    const provider=row.provider==='microsoft' ? 'Outlook' : 'Gmail';
    return '<p class="lc-eyebrow">'+esc(provider+' · Handlungsbedarf')+'</p>';
  }
  function quote(row){
    return '<details class="lc-source-expand"><summary>Textstelle aus der E-Mail</summary><blockquote class="mail-content">'+esc(row.evidence)+'</blockquote></details>';
  }
  function view(){
    if(!available && !error && !busy) return '';
    const cards=rows.map(row=>{
      const timing=mailActionTiming(row,today());
      return '<article class="lc-review-card mail-action-card"><header class="lc-review-head"><div>'+source(row)+
        '<h3>'+esc(row.action_label)+'</h3></div><span class="lc-review-status" data-tone="'+(timing==='Überfällig'||timing==='Heute fällig'?'warning':'neutral')+'">'+
        esc(timing)+'</span></header><div class="lc-followup-meta"><strong>'+esc(mailActionDate(row.due_on)?'Bis '+showDate(row.due_on):'Kein eindeutiges Datum')+
        '</strong><span>'+esc([row.sender_label,row.subject].filter(Boolean).join(' · '))+'</span><span>'+esc(showTimestamp(row.received_at))+'</span></div>'+
        quote(row)+'<div class="actions lc-card-actions">'+
        button('Aufgabe prüfen','mail-action-review',row.id,'tasks','primary')+
        button('Bereits erledigt','mail-action-complete',row.id,'check')+
        button('Ignorieren','mail-action-dismiss',row.id,'close')+'</div></article>';
    }).join('');
    return panel('Handlungsbedarf aus E-Mails','<div class="panel-body settings-content lc-followups">'+
      '<p>Neue klare Handlungsaufforderungen aus der aktivierten Mailprüfung. Erst nach deiner Bestätigung entsteht eine Aufgabe. Es wird keine E-Mail versendet.</p>'+
      (error?'<p class="banner" role="alert">'+esc(error)+'</p>':'')+
      (cards || empty('tasks',busy?'Handlungsbedarf wird geladen …':error?'Handlungsbedarf konnte nicht geprüft werden':'Kein offener Handlungsbedarf'))+
      (rows.length===50?'<p class="hint">Die ersten 50 Vorschläge werden angezeigt.</p>':'')+
      '<div class="actions">'+button('Handlungsbedarf aktualisieren','mail-action-refresh','','refresh')+'</div></div>');
  }
  function summary(){return {open:rows.length,partial:rows.length===50,incomplete:busy||Boolean(error)||!available,available,failed:Boolean(error),checking:busy};}
  async function decide(row,decision,fields={}){
    if(pending.has(row.id)) throw userError('Der Vorschlag wird bereits bearbeitet.');
    const epoch=ctx.epoch(), token=serial;
    pending.add(row.id);
    try{
      let result;
      try {result=get(await db.rpc('lifecase_decide_mail_action',{p_action_id:row.id,p_decision:decision,p_fields:fields}));}
      catch(ex){throw errorMessage(ex);}
      if(epoch!==ctx.epoch() || token!==serial) return false;
      if(result?.status!==(decision==='dismiss'?'dismissed':'done') || (decision==='accept' && !result?.record?.id)) {
        throw userError('Der Vorgang konnte nicht bestätigt werden. Aktualisiere den Vorschlag, bevor du es nochmals versuchst.');
      }
      rows=rows.filter(item=>item.id!==row.id);
      // A load already in progress may contain this now-decided suggestion.
      requestVersion++; busy=false; fetched=0;
      if(result.record) ctx.addRecord(result.record);
      ctx.notify(decision==='accept'?'Aufgabe übernommen.':decision==='complete'?'Handlungsbedarf als erledigt markiert.':'Vorschlag wird nicht weiter verfolgt.');
      draw();
      return true;
    }finally{if(epoch===ctx.epoch() && token===serial) pending.delete(row.id);}
  }
  function review(row){
    if(pending.has(row.id)) return;
    const seed=mailActionSeed(row,ctx.rows());
    const similar=matchingOpenTasks(row,ctx.rows());
    const modal=openDialog('Aufgabe aus E-Mail prüfen',
      '<p>LifeCase speichert erst nach deiner Bestätigung eine Aufgabe. Änderungen an der E-Mail oder ein Versand erfolgen nicht.</p>'+
      '<p>'+esc([row.sender_label,row.subject].filter(Boolean).join(' · '))+'</p>'+
      '<blockquote class="mail-content">'+esc(row.evidence)+'</blockquote>'+
      (similar.length?'<p class="banner">Eine gleichnamige offene Aufgabe mit diesem Datum ist bereits vorhanden. Prüfe zuerst den Kalender.</p>'+
        '<div class="actions">'+similar.slice(0,3).map(item=>button('Vorhandene Aufgabe öffnen','decision-record',item.id,'calendar')).join('')+'</div>':'')+
      '<div class="form-grid"><label class="input-wrap wide">Titel<input name="actionTitle" maxlength="160" required value="'+esc(seed.title)+'"></label>'+
      '<label class="input-wrap">Art<select name="actionKind">'+options(['Aufgabe','Frist'],seed.kind)+'</select></label>'+
      '<label class="input-wrap">Datum (optional bei Aufgabe)<input name="actionDate" type="date" value="'+esc(seed.date)+'"></label>'+
      (!seed.date?'<p class="hint wide">Kein eindeutiges Datum in der Quelle. Du kannst die Aufgabe undatiert speichern oder selbst ein Datum wählen.</p>':'')+
      (seed.cases.length?'<label class="input-wrap wide">Dossier<select name="actionCaseId">'+
        options([['','Ohne Dossier'],...seed.cases.map(item=>[item.id,nameOf(item)])],seed.caseId)+'</select></label>':'')+
      (seed.rationale?'<p class="hint wide">'+esc('Dossiervorschlag: '+seed.rationale)+'</p>':'')+
      '<p class="form-error wide" role="alert" hidden></p></div>',
      button('Abbrechen','close')+'<button type="submit" class="button primary">Aufgabe speichern</button>',true);
    const form=modal.querySelector('form');
    form.elements.actionKind.addEventListener('change',()=>{form.elements.actionDate.required=form.elements.actionKind.value==='Frist';});
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const submit=form.querySelector('[type="submit"]');
      if(submit.disabled) return;
      const epoch=ctx.epoch();
      submit.disabled=true;
      try{
        const data=new FormData(form);
        let fields;
        try { fields=mailActionFields({title:data.get('actionTitle'),date:data.get('actionDate'),kind:data.get('actionKind'),caseId:data.get('actionCaseId')},ctx.rows()); }
        catch(ex){throw userError(ex.message);}
        if(await decide(row,'accept',fields) && epoch===ctx.epoch() && form.isConnected && modal.open) closeDialog();
      }catch(ex){if(epoch===ctx.epoch() && form.isConnected) errorAt(form,ex);}
      finally{if(form.isConnected) submit.disabled=false;}
    });
  }
  function click(action){
    if('mailActionRefresh' in action){load(true);return true;}
    const key=['mailActionReview','mailActionComplete','mailActionDismiss'].find(k=>k in action);
    if(!key) return false;
    const row=rows.find(item=>item.id===action[key]);
    if(!row || pending.has(row.id)) return true;
    if(key==='mailActionReview') review(row);
    else decide(row,key==='mailActionComplete'?'complete':'dismiss').catch(ex=>ctx.notify(message(ex)));
    return true;
  }
  return {load,reset,view,summary,click};
}
