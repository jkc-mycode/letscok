import { IAddNoShowDto } from '@letscok/shared-types';
import { IsString } from 'class-validator';

export class AddNoShowDto implements IAddNoShowDto {
  @IsString()
  memberId: string;
}
