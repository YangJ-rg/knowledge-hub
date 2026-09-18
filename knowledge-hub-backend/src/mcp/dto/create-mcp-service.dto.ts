import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  Length,
} from 'class-validator';
import type { McpTransport } from '../../config/mcp.config';

export class CreateMcpServiceDto {
  @IsString() @Length(1, 120) name: string;
  @IsString() @Length(1, 80) slug: string;
  @IsOptional() @IsString() description?: string;
  @IsIn(['streamable_http', 'stdio']) transport: McpTransport;
  @IsOptional() @IsUrl({ require_tld: false }) endpoint?: string;
  @IsOptional() @IsString() command?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) args?: string[];
  @IsOptional() @IsString() cwd?: string;
  @IsOptional() @IsString() secret?: string;
  @IsOptional() @IsIn(['none', 'api_key', 'bearer']) authType?:
    'none' | 'api_key' | 'bearer';
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() trusted?: boolean;
  @IsOptional() @IsBoolean() agentEnabled?: boolean;
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  agentAllowedTools?: string[];
  @IsOptional() @IsObject() agentToolPolicies?: Record<
    string,
    {
      riskLevel: 'read_only' | 'confirm_required' | 'forbidden';
      maxOutputChars?: number;
      timeoutMs?: number;
      maxCallsPerAsk?: number;
    }
  >;
  @IsOptional() @IsInt() @Min(1000) @Max(120000) timeoutMs?: number;
  @IsOptional() @IsInt() @Min(1) @Max(32) maxConcurrency?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) allowedTools?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) blockedTools?: string[];
}
