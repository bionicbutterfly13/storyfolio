import { Injectable } from '@nestjs/common';
import { LoggingRepository } from 'src/repositories/logging.repository.js';

@Injectable()
export class TextEmbeddingRepository {
  constructor(private logger: LoggingRepository) {
    this.logger.setContext(TextEmbeddingRepository.name);
  }

  private async request(url: string, path: string, options?: RequestInit): Promise<unknown> {
    try {
      const response = await fetch(`${url.replace(/\/$/, '')}/${path}`, options);
      if (response.ok) {
        return await response.json();
      }

      this.logger.warn(
        `Text embedding request to "${url}" failed with status ${response.status}: ${response.statusText}`,
      );
    } catch (error: Error | unknown) {
      this.logger.warn(`Text embedding request to "${url}" failed`, error);
    }

    throw new Error(`Text embedding request '${path}' failed for URL "${url}"`);
  }

  async embed(url: string, text: string): Promise<string> {
    const response = await this.request(url, 'embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: text, truncate: true, normalize: true }),
    });
    const vector: unknown = Array.isArray(response) ? response[0] : undefined;
    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))
    ) {
      throw new Error('Text embedding response must contain a nonempty numeric vector');
    }
    return JSON.stringify(vector);
  }

  async getInfo(url: string): Promise<{ modelId: string; dimension: number }> {
    const info = await this.request(url, 'info');
    if (
      !info ||
      typeof info !== 'object' ||
      !('model_id' in info) ||
      typeof info.model_id !== 'string' ||
      !info.model_id
    ) {
      throw new Error('Text embedding info response is missing model_id');
    }
    const embedding = await this.embed(url, 'dimension probe');
    return { modelId: info.model_id, dimension: JSON.parse(embedding).length };
  }

  async isHealthy(url: string): Promise<boolean> {
    try {
      const response = await fetch(`${url.replace(/\/$/, '')}/health`);
      return response.status === 200;
    } catch {
      return false;
    }
  }
}
