import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AlbumResponseDto } from 'src/dtos/album.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { VaultResetDto, VaultSetupDto, VaultUnlockDto } from 'src/dtos/vault.dto.js';
import { VaultAttempt, VaultRepository } from 'src/repositories/vault.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { AlbumService } from 'src/services/album.service.js';
import { requireVaultSession } from 'src/utils/vault-access.js';

@Injectable()
export class VaultService {
  constructor(
    private repository: VaultRepository,
    private albums: AlbumService,
    @Inject(WebsocketRepository) private websocket?: WebsocketRepository,
  ) {}
  status(auth: AuthDto) {
    return this.repository.status(auth);
  }
  async setup(auth: AuthDto, dto: VaultSetupDto) {
    await this.verify(auth, { ...dto, operation: 'setup' });
    return this.status(auth);
  }
  async reset(auth: AuthDto, dto: VaultResetDto) {
    await this.verify(auth, { ...dto, pin: dto.newPin, operation: 'reset' });
    this.websocket?.clientSend('on_vault_invalidate', auth.user.id);
    return this.status(auth);
  }
  async unlock(auth: AuthDto, dto: VaultUnlockDto) {
    await this.verify(auth, { ...dto, operation: 'unlock' });
    return this.status(auth);
  }
  async activity(auth: AuthDto) {
    requireVaultSession(auth);
    if (!(await this.repository.activity(auth))) {
      throw new HttpException('Unlock hidden galleries first', HttpStatus.LOCKED);
    }
    return this.status(auth);
  }
  async lock(auth: AuthDto) {
    const cleared = await this.repository.lock(auth);
    if (cleared) this.websocket?.clientSend('on_vault_invalidate', auth.session!.id);
    return this.status(auth);
  }
  private async verify(auth: AuthDto, attempt: VaultAttempt) {
    requireVaultSession(auth);
    const result = await this.repository.attempt(auth, attempt);
    if (result.kind === 'throttled') {
      throw new HttpException(
        { statusCode: 429, message: 'Please try again later', retryAfter: result.retryAfter },
        429,
      );
    }
    if (result.kind === 'invalid') throw new UnauthorizedException('Unable to verify credentials');
    if (result.kind !== 'ok') throw new BadRequestException('Vault configuration does not permit this operation');
  }
  private async requireUnlocked(auth: AuthDto) {
    requireVaultSession(auth);
    const status = await this.status(auth);
    if (!status.unlocked) throw new HttpException('Unlock hidden galleries first', HttpStatus.LOCKED);
  }
  async list(auth: AuthDto): Promise<AlbumResponseDto[]> {
    await this.requireUnlocked(auth);
    const ids = await this.repository.hiddenAlbumIds(auth);
    return Promise.all(ids.map(({ albumId }) => this.albums.get(auth, albumId)));
  }
  async setHidden(auth: AuthDto, albumId: string, hidden: boolean) {
    await this.requireUnlocked(auth);
    if (!(await this.repository.setHidden(auth, albumId, hidden)))
      throw new NotFoundException('Owned album with exclusively owned media is required');
    const audience = await this.repository.invalidationAudience(auth.user.id, albumId);
    for (const userId of audience) this.websocket?.clientSend('on_vault_invalidate', userId);
  }
}
