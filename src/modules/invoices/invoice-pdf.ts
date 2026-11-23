/** Deterministic, dependency-free PDF rendering for issued customer invoices.
 * The original invoice/tax/settlement records remain the sole source of truth;
 * this is a downloadable document, not a tax-compliance certification.
 */
export interface InvoicePdfData {
  number:string; issuedAt:Date; supplier:string; currency:string;
  subtotal:string; tax:string; total:string; due:string;status:string;
  items:Array<{description:string;quantity:string;price:string;total:string}>;
}
function safeText(value:string):string {
  return value.replace(/[^\x20-\x7e]/g,'?').replace(/[\\()]/g,'\\$&');
}
export function renderInvoicePdf(data:InvoicePdfData):Buffer {
  const lines:string[]=[
    'CHARGING INVOICE',
    'Supplier: '+data.supplier,
    'Invoice: '+data.number,
    'Issued: '+data.issuedAt.toISOString(),
    'Status: '+data.status,
    'Currency: '+data.currency,
    '',
    'Items:'
  ];
  for(const item of data.items){
    lines.push(item.description.slice(0,55));
    lines.push('  Qty '+item.quantity+' x '+item.price+' = '+item.total);
  }
  lines.push('','Subtotal: '+data.subtotal+' '+data.currency,
    'Tax: '+data.tax+' '+data.currency,
    'Total: '+data.total+' '+data.currency,
    'Outstanding: '+data.due+' '+data.currency,
    'This invoice records supplied EV charging energy.');
  if(lines.length>55)throw new Error('Invoice document exceeds supported page layout');
  let content='BT /F1 11 Tf 14 TL 45 796 Td\n';
  for(const [index,line] of lines.entries()){
    if(index)content+='T*\n';
    content+='('+safeText(line.slice(0,100))+') Tj\n';
  }
  content+='ET\n';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+Buffer.byteLength(content,'latin1')+' >>\nstream\n'+content+'endstream'
  ];
  let pdf='%PDF-1.4\n';
  const offsets:number[]=[0];
  for(let i=0;i<objects.length;i++){
    offsets[i+1]=Buffer.byteLength(pdf,'latin1');
    pdf+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';
  }
  const start=Buffer.byteLength(pdf,'latin1');
  pdf+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
  for(let i=1;i<=objects.length;i++)
    pdf+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';
  pdf+='trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\n'+
    'startxref\n'+start+'\n%%EOF\n';
  return Buffer.from(pdf,'latin1');
}
