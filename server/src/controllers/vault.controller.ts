import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { AlbumResponseDto } from 'src/dtos/album.dto.js';
import { VaultActivityDto, VaultResetDto, VaultSetupDto, VaultStatusDto, VaultUnlockDto } from 'src/dtos/vault.dto.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { VaultService } from 'src/services/vault.service.js';
import { UUIDParamDto } from 'src/validation.js';

@ApiTags('Vault')
@Controller('vault')
export class VaultController {
  constructor(private service: VaultService) {}

  @Get()
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  getVaultStatus(@Auth() auth: AuthDto): Promise<VaultStatusDto> {
    return this.service.status(auth);
  }

  @Post('setup')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  setupVault(@Auth() auth: AuthDto, @Body() dto: VaultSetupDto): Promise<VaultStatusDto> {
    return this.service.setup(auth, dto);
  }

  @Post('unlock')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  unlockVault(@Auth() auth: AuthDto, @Body() dto: VaultUnlockDto): Promise<VaultStatusDto> {
    return this.service.unlock(auth, dto);
  }

  @Post('activity')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  renewVaultActivity(@Auth() auth: AuthDto, @Body() _dto: VaultActivityDto): Promise<VaultStatusDto> {
    return this.service.activity(auth);
  }

  @Post('lock')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  lockVault(@Auth() auth: AuthDto): Promise<VaultStatusDto> {
    return this.service.lock(auth);
  }

  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  resetVault(@Auth() auth: AuthDto, @Body() dto: VaultResetDto): Promise<VaultStatusDto> {
    return this.service.reset(auth, dto);
  }

  @Get('albums')
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  getVaultAlbums(@Auth() auth: AuthDto): Promise<AlbumResponseDto[]> {
    return this.service.list(auth);
  }

  @Put('albums/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  hideVaultAlbum(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.setHidden(auth, id, true);
  }

  @Delete('albums/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  unhideVaultAlbum(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.setHidden(auth, id, false);
  }
}
