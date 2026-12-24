import { isISO8601, ValidateBy, type ValidationOptions } from 'class-validator';

const ABSOLUTE_DATETIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function isAbsoluteDateTime(value:unknown):value is string{
  return typeof value==='string' && ABSOLUTE_DATETIME.test(value) &&
    isISO8601(value,{strict:true,strictSeparator:true}) &&
    Number.isFinite(Date.parse(value));
}

export function IsAbsoluteDateTime(options?:ValidationOptions){
  return ValidateBy({name:'isAbsoluteDateTime',validator:{
    validate:isAbsoluteDateTime,
    defaultMessage:()=> 'Must be a valid absolute datetime with Z or an explicit UTC offset',
  }},options);
}
