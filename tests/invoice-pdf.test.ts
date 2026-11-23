import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderInvoicePdf } from '../src/modules/invoices/invoice-pdf.js';

test('invoice PDF embeds Unicode fonts and keeps Urdu supplier and descriptions renderable',async()=>{
  const doc=await renderInvoicePdf({
    number:'INV-TEST-2026',issuedAt:new Date('2026-11-23T13:00:00Z'),
    supplier:'پاکستان چارجنگ',currency:'PKR',subtotal:'52.000000',
    tax:'0.000000',total:'52.000000',due:'52.000000',status:'ISSUED',
    items:[{description:'چارجنگ سروس',quantity:'1',price:'52.000000',total:'52.000000'}],
  });
  assert.match(doc.subarray(0,12).toString('ascii'),/^%PDF-1\.[3-7]/);
  assert.ok(doc.length>10000,'Embedded fonts must be included in PDF bytes');
  const pdf=doc.toString('latin1');
  assert.match(pdf,/\/ToUnicode/);
  assert.match(pdf,/\/FontFile[23]?/);
  assert.match(pdf,/\/Type \/Page\b/);
});

test('invoice PDF preserves international Latin names and paginates long item lists',async()=>{
  const doc=await renderInvoicePdf({
    number:'INV-LONG-001',issuedAt:new Date('2026-11-23T13:00:00Z'),
    supplier:'München Zürich',currency:'EUR',subtotal:'128.000000',
    tax:'0.000000',total:'128.000000',due:'128.000000',status:'ISSUED',
    items:Array.from({length:85},(_,i)=>({
      description:'International charging line '+i,quantity:'1',
      price:'1.500000',total:'1.500000',
    })),
  });
  const pdf=doc.toString('latin1');
  assert.ok((pdf.match(/\/Type \/Page\b/g)??[]).length>=2,'Long invoice must paginate');
});
