import 'reflect-metadata';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { AddressesService } from './addresses.service';
import {
  AddressInputSchemaDoc,
  AddressSchemaDoc,
  type CreateAddressInput,
  type UpdateAddressInput,
} from './addresses.service';

/**
 * U06 — customer/worker address book CRUD (docs/05 §3).
 *
 * Every route is owner-scoped: the session user id comes from the verified
 * session (`@CurrentUser`), never from the body or path.
 */
@Controller('api/v1/addresses')
@UseGuards(AuthGuard)
@ApiTags('Addresses')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class AddressesController {
  constructor(private readonly addresses: AddressesService) {}

  @Get()
  @ApiOperation({
    summary: 'List my addresses',
    description:
      'Owner-scoped list, default address first, then most recently created.',
  })
  @ApiResponse({
    status: 200,
    description: 'The user’s addresses',
    schema: { type: 'array', items: AddressSchemaDoc },
  })
  list(@CurrentUser() user: SessionUser) {
    return this.addresses.list(user.id);
  }

  @Post()
  @ApiOperation({
    summary: 'Create an address',
    description:
      'Coordinates come from the client (map pin) or Google geocoding when only text is sent. lat/lng must be provided as a pair. `isDefault: true` clears the previous default for the user (one default per user). 422 when coordinates are mandatory but unobtainable (no lat/lng and no GOOGLE_MAPS_API_KEY).',
  })
  @ApiBody({ schema: AddressInputSchemaDoc })
  @ApiResponse({
    status: 201,
    description: 'Created address',
    schema: AddressSchemaDoc,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed (pincode format, missing line1/city, …)',
  })
  @ApiResponse({
    status: 422,
    description: 'No coordinates and geocoding unavailable',
  })
  create(@CurrentUser() user: SessionUser, @Body() body: CreateAddressInput) {
    return this.addresses.create(user.id, body);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one of my addresses' })
  @ApiParam({
    name: 'id',
    type: 'string',
    format: 'uuid',
    description: 'Address UUID',
  })
  @ApiResponse({
    status: 200,
    description: 'The address',
    schema: AddressSchemaDoc,
  })
  @ApiResponse({
    status: 404,
    description: 'Address not found (or not owned by you)',
  })
  get(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.addresses.get(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update an address',
    description:
      'Partial update — any subset of the address fields. When only the label is changed, existing coordinates are kept. Changing address text without new lat/lng triggers geocoding (422 if it fails).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({ schema: AddressInputSchemaDoc })
  @ApiResponse({
    status: 200,
    description: 'Updated address',
    schema: AddressSchemaDoc,
  })
  @ApiResponse({ status: 404, description: 'Address not found' })
  @ApiResponse({ status: 422, description: 'Resolution of coordinates failed' })
  update(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAddressInput,
  ) {
    return this.addresses.update(user.id, id, body);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an address' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Deleted',
    schema: { example: { ok: true } },
  })
  @ApiResponse({ status: 404, description: 'Address not found' })
  async remove(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ ok: true }> {
    await this.addresses.remove(user.id, id);
    return { ok: true };
  }
}
