import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { AppLockResetDto, AppLockStatusDto, AppLockUnlockDto } from 'src/dtos/app-lock.dto.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { APP_LOCK_HEADER, AppLockService } from 'src/services/app-lock.service.js';

// fork: app-wide PIN lock
@ApiTags('App lock')
@Controller('app-lock')
export class AppLockController {
  constructor(private service: AppLockService) {}

  @Get()
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  getAppLockStatus(@Auth() auth: AuthDto, @Req() request: Request): Promise<AppLockStatusDto> {
    return this.service.status(auth, request);
  }

  @Post('unlock')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  unlockApp(@Auth() auth: AuthDto, @Req() request: Request, @Body() dto: AppLockUnlockDto): Promise<AppLockStatusDto> {
    return this.service.unlock(auth, request, dto);
  }

  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  resetAppLockPin(
    @Auth() auth: AuthDto,
    @Req() request: Request,
    @Body() dto: AppLockResetDto,
  ): Promise<AppLockStatusDto> {
    return this.service.reset(auth, request, dto);
  }

  @Post('activity')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  async renewAppLockActivity(
    @Auth() auth: AuthDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AppLockStatusDto> {
    try {
      return await this.service.activity(auth, request);
    } catch (error) {
      response.setHeader(APP_LOCK_HEADER, 'locked');
      throw error;
    }
  }

  @Post('lock')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: false })
  @Header('Cache-Control', 'private, no-store')
  lockApp(@Auth() auth: AuthDto, @Req() request: Request): Promise<AppLockStatusDto> {
    return this.service.lock(auth, request);
  }
}
