import assert from 'node:assert/strict';
import test from 'node:test';
import { slotCandidates, slotClock } from '../src/modules/reservations/reservations.service.js';

test('station-local weekday follows the database ISO 1–7 contract',()=>{
  assert.equal(slotClock(new Date('2024-01-01T06:00:00Z'),'Asia/Kolkata').weekday,1);
  assert.equal(slotClock(new Date('2024-01-07T06:00:00Z'),'Asia/Kolkata').weekday,7);
  assert.equal(slotClock(new Date('2024-01-07T23:00:00Z'),'Asia/Kolkata').weekday,1);
});

test('slot candidate jumps match minute scanning across UTC offsets and DST folds',()=>{
  for(const [zone,start] of [
    ['Asia/Kolkata','2027-01-15T00:00:00Z'],
    ['America/New_York','2027-03-13T00:00:00Z'],
    ['America/New_York','2027-11-06T00:00:00Z'],
    ['Australia/Lord_Howe','2027-04-03T00:00:00Z'],
    ['Australia/Lord_Howe','2027-10-02T00:00:00Z'],
  ]){
    const lower=Date.parse(start),upper=lower+72*3_600_000;
    for(const slotMinutes of [5,7,15,30,60]){
      const scanned:number[]=[];
      for(let ms=lower;ms<upper;ms+=60_000)
        if(slotClock(new Date(ms),zone).minute%slotMinutes===0)scanned.push(ms);
      assert.deepEqual([...slotCandidates(lower,upper,slotMinutes,zone)].map(x=>x.ms),scanned,
        `${zone} ${start} ${slotMinutes}`);
    }
  }
});
