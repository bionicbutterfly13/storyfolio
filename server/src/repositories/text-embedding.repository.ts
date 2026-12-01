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

  /**
   * fork: meaning highlight - several texts in one request (TEI accepts an array of inputs, at most its
   * max_client_batch_size, 32 by default); one vector per text, in order.
   */
  async embedMany(url: string, texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }
    const response = await this.request(url, 'embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: texts, truncate: true, normalize: true }),
    });
    if (
      !Array.isArray(response) ||
      response.length !== texts.length ||
      response.some(
        (vector) =>
          !Array.isArray(vector) ||
          vector.length === 0 ||
          vector.some((value) => typeof value !== 'number' || !Number.isFinite(value)),
      )
    ) {
      throw new Error('Text embedding response must contain one nonempty numeric vector per input');
    }
    if (response.some((vector) => vector.length !== response[0].length)) {
      throw new Error('Text embedding response must contain vectors of the same length');
    }
    return response as number[][];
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
