/** OCPP 1.6J remote stop requires a positive decimal transaction identifier. */
export function validOcpp16TransactionId(value:string):boolean {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}
