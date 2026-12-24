import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

/** Shared page/limit contract for the management list endpoints. */
export class ManagementPaginationDto {
  @ApiPropertyOptional({type:'integer',default:1,minimum:1})
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) page=1;
  @ApiPropertyOptional({type:'integer',default:20,minimum:1,maximum:100})
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit=20;
}

export function paginationOffset(q:{page:number;limit:number}){
  return {skip:(q.page-1)*q.limit,take:q.limit};
}
