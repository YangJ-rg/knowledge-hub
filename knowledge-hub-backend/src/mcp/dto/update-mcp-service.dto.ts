import { PartialType } from '@nestjs/mapped-types';
import { CreateMcpServiceDto } from './create-mcp-service.dto';

export class UpdateMcpServiceDto extends PartialType(CreateMcpServiceDto) {}
