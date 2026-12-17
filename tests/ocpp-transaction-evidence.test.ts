import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { loadOcmfTrust, signedMeterSignatureResults, signedMeterTransactionBinding }
  from '../src/modules/ocpp/ocmf-signature.js';
import {
  boundarySampleWithinEvent, boundarySamplesChronological, energyWh,
  InvalidMeterEvidenceError, normalizeMeterValues16, normalizeMeterValues201,
  normalizeTransactionEvent201, transactionBoundary201,
} from '../src/modules/ocpp/transaction-evidence.js';

test('energy values preserve Wh exactly and reject unsupported precision', () => {
  assert.equal(energyWh('1.234', 'kWh').toString(), '1234');
  assert.equal(energyWh('1234', 'Wh').toString(), '1234');
  assert.equal(energyWh('0.1230', 'kWh').toString(), '123');
  for (const value of ['-1', 'NaN', 'Infinity']) {
    assert.throws(() => energyWh(value, 'Wh'), InvalidMeterEvidenceError);
  }
  assert.equal(energyWh('0.0001', 'kWh').toString(),'0.1');
  assert.throws(() => energyWh('0.0000001', 'Wh'), InvalidMeterEvidenceError);
  assert.throws(() => energyWh('1', 'J'), InvalidMeterEvidenceError);
});

test('1.6 MeterValues selects only cumulative energy and retains transaction identity', () => {
  const event = normalizeMeterValues16({
    connectorId: 1, transactionId: 42,
    meterValue: [{ timestamp: '2026-11-23T00:00:00Z', sampledValue: [
      { value: '20', measurand: 'Power.Active.Import', unit: 'W' },
      { value: '1.25', measurand: 'Energy.Active.Import.Register', unit: 'kWh' },
    ] }],
  });
  assert.equal(event.transactionId, '42');
  assert.deepEqual(event.samples.map((v) => v.meterWh.toString()), ['1250']);
  assert.deepEqual(event.telemetry.map(v=>[v.measurand,v.value.toString(),v.unit]),
    [['Power.Active.Import','20','W']]);
  assert.equal(normalizeMeterValues16({connectorId:0,meterValue:[{
    timestamp:'2026-11-23T00:00:00Z',sampledValue:[{value:'1'}]}]}).connectorNumber,0);
  assert.equal(normalizeMeterValues16({connectorId:1,meterValue:[{
    timestamp:'2026-11-23T00:00:00Z',sampledValue:[{value:'1'}]}]}).transactionId,undefined);
  assert.throws(() => normalizeMeterValues16({connectorId:1,meterValue:[]}),
    InvalidMeterEvidenceError);
  assert.throws(() => normalizeMeterValues16({connectorId:1,transactionId:-1,
    meterValue:[{timestamp:'2026-11-23T00:00:00Z',sampledValue:[]}]}),
  InvalidMeterEvidenceError);
  assert.throws(() => normalizeMeterValues16({ connectorId: -1, meterValue: [] }),
    InvalidMeterEvidenceError);
  assert.throws(() => normalizeMeterValues16({ connectorId: 1,transactionId:0,meterValue: [] }),
    InvalidMeterEvidenceError);
});

test('multiple meter locations select the unique Outlet register without adding energy',()=>{
  const timestamp='2026-11-23T00:00:00Z';
  const readings=(sampledValue:Array<{value:string;location?:string}>)=>
    normalizeMeterValues16({connectorId:1,transactionId:42,
      meterValue:[{timestamp,sampledValue}]});
  assert.deepEqual(readings([{value:'100',location:'Inlet'},
    {value:'101',location:'Outlet'},{value:'102',location:'Cable'}])
    .samples.map(sample=>sample.meterWh.toString()),['101']);
  assert.deepEqual(readings([{value:'100',location:'Inlet'},
    {value:'102',location:'Cable'}]).samples,[]);
  assert.throws(()=>readings([{value:'101',location:'Outlet'},
    {value:'102'}]),InvalidMeterEvidenceError);
});

test('2.0.1 explicit boundaries do not collapse different physical meter locations',()=>{
  const at=new Date('2026-11-23T00:00:00Z');
  assert.throws(()=>transactionBoundary201([
    {reportedAt:at,meterWh:energyWh('1000'),context:'Transaction.End',location:'Outlet'},
    {reportedAt:at,meterWh:energyWh('1000'),context:'Transaction.End',location:'Inlet'},
  ],'Ended',at),InvalidMeterEvidenceError);
});

test('electrical telemetry is unit-normalized and rejects unverified units',()=>{
  const event=normalizeMeterValues16({connectorId:1,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
    sampledValue:[{value:'7.2',measurand:'Power.Active.Import',unit:'kW'},
      {value:'230',measurand:'Voltage',unit:'V'},{value:'31.3',measurand:'Current.Import',unit:'A'}]}]});
  assert.deepEqual(event.telemetry.map(v=>v.value.toString()),['7200','230','31.3']);
  const invalidOptional=normalizeMeterValues16({connectorId:1,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
    sampledValue:[{value:'not-a-number',measurand:'Power.Active.Import',unit:'W'},
      {value:'100',measurand:'Energy.Active.Import.Register',unit:'Wh'}]}]});
  assert.deepEqual(invalidOptional.telemetry,[]);
  assert.equal(invalidOptional.samples[0]!.meterWh.toString(),'100');
  const ended=normalizeTransactionEvent201({eventType:'Ended',timestamp:'2026-11-23T00:00:00Z',
    triggerReason:'EVDeparted',seqNo:1,transactionInfo:{transactionId:'ended-invalid-telemetry'},
    meterValue:[{timestamp:'2026-11-23T00:00:00Z',sampledValue:[
      {value:7,measurand:'Power.Active.Import',unitOfMeasure:{unit:'W',multiplier:99}},
      {value:100,measurand:'Energy.Active.Import.Register',unitOfMeasure:{unit:'Wh',multiplier:0}},
    ]}]});
  assert.equal(ended.samples[0]!.meterWh.toString(),'100');
  assert.deepEqual(ended.telemetry,[]);
  const two=normalizeMeterValues201({evseId:1,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
    sampledValue:[{value:7.2,measurand:'Power.Active.Import',unitOfMeasure:{unit:'kW'}}]}]});
  assert.equal(two.telemetry[0]!.value.toString(),'7200');
});

test('2.0.1 applies unit scale and multiplier independently for electrical telemetry',()=>{
  const kw=normalizeMeterValues201({evseId:1,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
    sampledValue:[{value:7,measurand:'Power.Active.Import',
      unitOfMeasure:{unit:'kW',multiplier:0}}]}]});
  const watts=normalizeMeterValues201({evseId:1,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
    sampledValue:[{value:7,measurand:'Power.Active.Import',
      unitOfMeasure:{unit:'W',multiplier:3}}]}]});
  assert.equal(kw.telemetry[0]!.value.toString(),'7000');
  assert.equal(watts.telemetry[0]!.value.toString(),'7000');
});

test('2.0.1 energy multipliers normalize to exact whole Wh within storage bounds',()=>{
  assert.equal(energyWh('25','Wh',3).toString(),'25000');
  assert.equal(energyWh('12.5','kWh').toString(),'12500');
  assert.equal(energyWh('12500','Wh',-2).toString(),'125');
  assert.equal(energyWh('12500','Wh',-3).toString(),'12.5');
  assert.throws(()=>energyWh('1','Wh',13),InvalidMeterEvidenceError);
  assert.throws(()=>energyWh('100000000000000','Wh'),InvalidMeterEvidenceError);
});

test('2.0.1 boundary selection uses context, not array order or phase registers',()=>{
  const at=new Date('2026-11-23T00:00:00Z');
  const later=new Date('2026-11-23T01:00:00Z');
  const samples=[
    {reportedAt:later,meterWh:energyWh('2000'),context:'Sample.Periodic'},
    {reportedAt:at,meterWh:energyWh('1000'),context:'Transaction.Begin'},
  ];
  assert.equal(transactionBoundary201(samples,'Started'),samples[1]);
  assert.equal(transactionBoundary201(samples,'Ended'),undefined);
  assert.throws(()=>transactionBoundary201([
    {reportedAt:at,meterWh:energyWh('1000'),context:'Transaction.End'},
    {reportedAt:later,meterWh:energyWh('2000'),context:'Transaction.End'},
  ],'Ended'),InvalidMeterEvidenceError);
  const normalized=normalizeTransactionEvent201({
    eventType:'Started',timestamp:at.toISOString(),triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-boundary'},meterValue:[{timestamp:at.toISOString(),
      sampledValue:[{value:1,context:'Transaction.Begin'},
        {value:2,phase:'L1',context:'Sample.Periodic'}]}],
  });
  assert.equal(normalized.samples.length,1);
  assert.equal(normalized.samples[0]!.context,'Transaction.Begin');
});

test('transaction boundary timestamps allow bounded skew and offline history',()=>{
  const at=new Date(Date.now()-60_000);
  const sample=(offset:number)=>[{reportedAt:new Date(at.getTime()+offset),
    meterWh:energyWh('1000'),context:'Transaction.Begin'}];
  assert.ok(transactionBoundary201(sample(-4*60_000),'Started',at));
  assert.ok(transactionBoundary201(sample(4*60_000),'Started',at));
  assert.throws(()=>transactionBoundary201(sample(-6*60_000),'Started',at),
    InvalidMeterEvidenceError);
  assert.throws(()=>transactionBoundary201(sample(6*60_000),'Started',at),
    InvalidMeterEvidenceError);
  const offline=new Date('2026-01-01T00:00:00Z');
  assert.ok(transactionBoundary201([{reportedAt:offline,meterWh:energyWh('1'),
    context:'Transaction.Begin'}],'Started',offline));
  const start=new Date('2026-01-01T10:00:00Z');
  const stop=new Date('2026-01-01T12:00:00Z');
  assert.equal(boundarySampleWithinEvent(new Date('2026-01-01T10:04:00Z'),start),true);
  assert.equal(boundarySampleWithinEvent(new Date('2026-01-01T11:56:00Z'),stop),true);
  assert.equal(boundarySampleWithinEvent(new Date('2026-01-01T11:00:00Z'),start),false);
  assert.equal(boundarySampleWithinEvent(new Date('2026-01-01T11:00:00Z'),stop),false);
  assert.equal(boundarySampleWithinEvent(new Date('2026-01-01T10:00:00Z'),start),true);
});

test('overlapping clock-skew windows still require actual meter chronology',()=>{
  const start=new Date('2026-01-01T10:00:00Z');
  const stop=new Date('2026-01-01T10:06:00Z');
  const opening=new Date('2026-01-01T10:04:00Z');
  const closing=new Date('2026-01-01T10:02:00Z');
  assert.equal(boundarySampleWithinEvent(opening,start),true);
  assert.equal(boundarySampleWithinEvent(closing,stop),true);
  assert.equal(boundarySamplesChronological(opening,closing),false);
  assert.equal(boundarySamplesChronological(closing,opening),true);
});

test('2.0.1 TransactionEvent extracts stable transaction, sequence and meter evidence', () => {
  const event = normalizeTransactionEvent201({
    eventType: 'Updated', timestamp: '2026-11-23T00:00:00Z', triggerReason: 'MeterValuePeriodic',
    seqNo: 3, transactionInfo: { transactionId: 'tx-17' }, evse: { id: 2, connectorId: 1 },
    meterValue: [{ timestamp: '2026-11-23T00:00:01Z',
      sampledValue: [{ value: 12.345, measurand: 'Energy.Active.Import.Register',
        unitOfMeasure: { unit: 'kWh' } }] }],
  });
  assert.equal(event.transactionId, 'tx-17');
  assert.equal(event.sequenceNumber, 3);
  assert.equal(event.evseNumericId, 2);
  assert.equal(event.samples[0]!.meterWh.toString(), '12345');
  assert.throws(() => normalizeTransactionEvent201({
    eventType: 'Updated', timestamp: '2026-11-23T00:00:00Z', triggerReason: 'MeterValuePeriodic',
    seqNo: 4, transactionInfo: { transactionId: 'tx-17' },
    meterValue: [{ timestamp: '2026-11-23T00:00:01Z',
      sampledValue: [{ value: '12.345', measurand: 'Energy.Active.Import.Register' }] }],
  }), InvalidMeterEvidenceError);
  assert.throws(() => normalizeTransactionEvent201({
    eventType: 'Started', timestamp: 'bad', triggerReason: 'Authorized',
    seqNo: 0, transactionInfo: { transactionId: 'tx' },
  }), InvalidMeterEvidenceError);
});

test('2.0.1 allows Started/Ended without optional EVSE, idToken and meterValue', () => {
  const started=normalizeTransactionEvent201({
    eventType:'Started',timestamp:'2026-11-23T00:00:00Z',
    triggerReason:'RemoteStart',seqNo:0,
    transactionInfo:{transactionId:'tx-optional',remoteStartId:81},
  });
  assert.equal(started.remoteStartId,81);
  assert.equal(started.evseNumericId,undefined);
  assert.deepEqual(started.samples,[]);
  const ended=normalizeTransactionEvent201({
    eventType:'Ended',timestamp:'2026-11-23T01:00:00Z',
    triggerReason:'RemoteStop',seqNo:1,
    transactionInfo:{transactionId:'tx-optional'},
  });
  assert.equal(ended.samples.length,0);
});

test('2.0.1 standalone MeterValues accepts EVSE 0 as non-session telemetry', () => {
  const measured=normalizeMeterValues201({
    evseId:0,meterValue:[{timestamp:'2026-11-23T00:00:00Z',
      sampledValue:[{value:1.45,unitOfMeasure:{unit:'kWh'}}]}],
  });
  assert.equal(measured.evseNumericId,0);
  assert.equal(measured.samples[0]!.meterWh.toString(),'1450');
  assert.throws(()=>normalizeMeterValues201({evseId:-1,meterValue:[]}),
    InvalidMeterEvidenceError);
});

test('OCMF verification requires the meter serial and binds the signed register to its authorized transaction',()=>{
  const deviceId='10000000-1000-1000-1000-100000000001',connectorId='10000000-1000-1000-1000-100000000002';
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const trust=loadOcmfTrust(JSON.stringify([{deviceId,connectorId,meterSerial:'fixture-01',
    publicKeySpkiBase64:publicKey.export({type:'spki',format:'der'}).toString('base64')}]));
  const opened='2026-12-10T12:15:00.000Z',closed='2026-12-10T12:23:00.000Z';
  const tm=(timestamp:string)=>timestamp.replace('.',',').replace('Z','+0000 S');
  const session={connectorId,tokenHash:createHash('sha256').update('session-credential').digest('hex'),
    startedAt:new Date(opened),stoppedAt:new Date(closed),startWh:'100',stopWh:'250'};
  const meterFrame=(serial:Record<string,string>,value:number,token='session-credential',stopAt=closed,
    secondRegister?:string,exactEnd?:string)=>{
    const payload=JSON.stringify({...serial,PG:'T13',IS:true,ID:token,IT:'CENTRAL',
      RD:[{TX:'B',RV:100,RI:'1-b:1.8.0',RU:'Wh',ST:'G',TM:tm(opened)},
        {TX:'E',RV:value,TM:tm(stopAt),...(secondRegister?{RI:secondRegister}:{})}]})
      .replace(`"TX":"E","RV":${value}`,`"TX":"E","RV":${exactEnd??value}`);
    const signature=sign('sha256',Buffer.from(payload),privateKey).toString('hex');
    const signedMeterValue={encodingMethod:'OCMF',signingMethod:'',publicKey:'',
      signedMeterData:Buffer.from(`OCMF|${payload}|${JSON.stringify({SD:signature})}`).toString('base64')};
    return {meterValue:[{sampledValue:[{signedMeterValue}]}]};
  };
  assert.equal(signedMeterSignatureResults(meterFrame({GS:'fixture-01'},250),deviceId,trust)[0]?.status,
    'INVALID_ENVELOPE');
  assert.equal(signedMeterSignatureResults(meterFrame({GS:'fixture-01',MS:'wrong-meter'},250),deviceId,trust)[0]?.status,
    'METER_KEY_NOT_TRUSTED');
  assert.equal(signedMeterTransactionBinding(meterFrame({MS:'fixture-01'},250),deviceId,trust,session),
    'TRANSACTION_REGISTER_VERIFIED');
  assert.equal(signedMeterTransactionBinding(meterFrame({MS:'fixture-01'},251),deviceId,trust,session),
    'REGISTER_OR_TRANSACTION_MISMATCH');
  assert.equal(signedMeterTransactionBinding(meterFrame({MS:'fixture-01'},250,'wrong-customer'),deviceId,trust,session),
    'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(meterFrame({MS:'fixture-01'},250,'session-credential',
    '2026-12-10T12:21:00.000Z'),deviceId,trust,session),'REGISTER_OR_TRANSACTION_MISMATCH');
  assert.equal(signedMeterTransactionBinding(meterFrame({MS:'fixture-01'},250,'session-credential',
    closed,'1-b:2.8.0'),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  const rounded=meterFrame({MS:'fixture-01'},250,'session-credential',closed,undefined,'250.000000000000000001');
  assert.equal(signedMeterSignatureResults(rounded,deviceId,trust)[0]?.status,'SIGNATURE_VERIFIED');
  assert.equal(signedMeterTransactionBinding(rounded,deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  const signedRecord=(page:string,readings:object[],identity='session-credential',
    identificationType:string|undefined='CENTRAL',formatVersion:string|undefined='1.0')=>{
    const payload=JSON.stringify({MS:'fixture-01',PG:page,IS:true,ID:identity,
      ...(identificationType?{IT:identificationType}:{}),
      ...(formatVersion?{FV:formatVersion}:{}),RD:readings});
    const signature=sign('sha256',Buffer.from(payload),privateKey).toString('hex');
    return {encodingMethod:'OCMF',signingMethod:'',publicKey:'',
      signedMeterData:Buffer.from(`OCMF|${payload}|${JSON.stringify({SD:signature})}`).toString('base64')};
  };
  const beginning={TX:'B',RV:100,RI:'1-b:1.8.0',RU:'Wh',ST:'G',TM:tm(opened)};
  const ending={TX:'E',RV:250,TM:tm(closed)};
  const frame=(...records:object[])=>({meterValue:[{sampledValue:records.map(signedMeterValue=>
    ({signedMeterValue}))}]});
  assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[
    beginning,{TX:'C',RV:175,TM:tm('2026-12-10T12:19:00.000Z')},ending,
  ])),deviceId,trust,session),'TRANSACTION_REGISTER_VERIFIED');
  for(const identificationType of ['','DENIED','NONE'])
    assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[
      beginning,ending],undefined,identificationType)),deviceId,trust,session),
    'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[beginning]),
    signedRecord('T14',[ending],undefined,'LOCAL')),deviceId,trust,session),
  'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[beginning]),
    signedRecord('T14',[ending],undefined,'CENTRAL','2.0')),deviceId,trust,session),
  'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[
    beginning,{TX:'C',RV:175,EF:'E',TM:tm('2026-12-10T12:19:00.000Z')},
    {...ending,EF:''},
  ])),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(
    signedRecord('T13',[beginning]),signedRecord('T13',[ending]),
  ),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  const middle={TX:'C',RV:175,RI:'1-b:1.8.0',RU:'Wh',ST:'G',
    TM:tm('2026-12-10T12:19:00.000Z')};
  const last={...ending,RI:'1-b:1.8.0',RU:'Wh',ST:'G'};
  assert.equal(signedMeterTransactionBinding(frame(
    signedRecord('T1',[beginning]),signedRecord('T2',[middle]),signedRecord('T3',[last]),
  ),deviceId,trust,session),'TRANSACTION_REGISTER_VERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(
    signedRecord('T1',[beginning]),
    signedRecord('T2',[{TX:'X',EF:'E'},{...middle,EF:''}]),
    signedRecord('T3',[last]),
  ),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(
    signedRecord('T1',[beginning]),signedRecord('T3',[last]),
  ),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[
    beginning,{...middle,TX:'X'},ending,
  ])),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(signedRecord('T13',[
    beginning,{...middle,TM:tm('2026-12-10T12:20:00.000Z')},middle,ending,
  ])),deviceId,trust,session),'REGISTER_OR_TRANSACTION_MISMATCH');
  assert.equal(signedMeterTransactionBinding(frame(
    signedRecord('T13',[beginning,ending]),signedRecord('T14',[middle],'different-customer'),
  ),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
  assert.equal(signedMeterTransactionBinding(frame(
    signedRecord('T13',[beginning,ending]),signedRecord('T14',[middle]),
  ),deviceId,trust,session),'SIGNED_BOUNDARIES_UNVERIFIED');
});
