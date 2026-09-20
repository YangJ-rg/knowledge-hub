import { IsIn, IsString, MinLength } from 'class-validator';

export class DeleteGraphNodeDto {
  @IsString()
  @MinLength(1)
  id!: string;

  @IsString()
  @IsIn(['document', 'knowledge', 'tag', 'category'])
  type!: 'document' | 'knowledge' | 'tag' | 'category';
}
