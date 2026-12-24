import { applyDecorators, SetMetadata, type Type } from '@nestjs/common';
import { ApiExtraModels, ApiProperty, ApiPropertyOptional, ApiResponse, getSchemaPath } from '@nestjs/swagger';

export const SKIP_RESPONSE_WRAP = 'skipResponseWrap';
export const RESPONSE_MESSAGE = 'responseMessage';

export const SkipResponseWrap = () => SetMetadata(SKIP_RESPONSE_WRAP, true);
export const ResponseMessage = (message: string) => SetMetadata(RESPONSE_MESSAGE, message);

export class PageMetaDto {
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty() totalPages!: number;
}

export class ApiSuccessResponseDto {
  @ApiProperty({ example: true }) success!: true;
  @ApiProperty({ example: 'Operation successful' }) message!: string;
  @ApiProperty({ anyOf: [
    { type: 'object', additionalProperties: true, nullable: true },
    { type: 'array', items: {}, nullable: true },
  ] }) data!: unknown;
  @ApiPropertyOptional({ type: PageMetaDto }) meta?: PageMetaDto;
}

export class ApiErrorResponseDto {
  @ApiProperty({ example: false }) success!: false;
  @ApiProperty({ example: 'User not found' }) message!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true, example: null }) data!: null;
  @ApiProperty({ type: 'object', properties: { code: { type: 'string', example: 'USER_NOT_FOUND' } } })
  error!: { code: string };
}

export const ApiStandardResponse = (status = 200, description = 'Operation successful') =>
  applyDecorators(ApiResponse({ status, description, type: ApiSuccessResponseDto }),
    ApiResponse({ status: 400, description: 'Validation or request error', type: ApiErrorResponseDto }),
    ApiResponse({ status: 401, description: 'Authentication required or invalid', type: ApiErrorResponseDto }),
    ApiResponse({ status: 429, description: 'Rate limit exceeded', type: ApiErrorResponseDto }));

export const ApiDataResponse = (model: Type<unknown>, options: {
  status?: number; description?: string; array?: boolean; paginated?: boolean;
} = {}) => {
  const dataSchema = options.array
    ? { type: 'array', items: { $ref: getSchemaPath(model) } }
    : { $ref: getSchemaPath(model) };
  return applyDecorators(
    ApiExtraModels(ApiSuccessResponseDto, ApiErrorResponseDto, PageMetaDto, model),
    ApiResponse({ status: options.status ?? 200, description: options.description ?? 'Operation successful',
      schema: { allOf: [{ $ref: getSchemaPath(ApiSuccessResponseDto) }, {
        properties: { data: dataSchema,
          ...(options.paginated ? { meta: { $ref: getSchemaPath(PageMetaDto) } } : {}) },
      }] },
    }),
    ApiResponse({ status: 400, description: 'Validation or request error', type: ApiErrorResponseDto }),
    ApiResponse({ status: 401, description: 'Authentication required or invalid', type: ApiErrorResponseDto }),
    ApiResponse({ status: 429, description: 'Rate limit exceeded', type: ApiErrorResponseDto }),
  );
};

export interface PaginatedData<T> {
  data: T[];
  meta: PageMetaDto;
}

export function paginated<T>(data: T[], page: number, limit: number, total: number): PaginatedData<T> {
  return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}
