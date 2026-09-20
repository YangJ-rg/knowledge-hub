import { IsBoolean } from 'class-validator';

export class UpdateCodeRepositoryVisibilityDto {
  @IsBoolean()
  isPublic: boolean;
}
