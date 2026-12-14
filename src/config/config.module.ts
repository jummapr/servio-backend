import { Module } from '@nestjs/common';
import type { Provider } from '@nestjs/common';
import type { Logger as PinoLogger } from 'pino';
import { AppConfig, loadConfig } from './config';
import { buildLogger, ServioLogger } from '../logger/logger.service';

/**
 * DI tokens. Inject with @Inject(CONFIG) for the validated config and
 * @Inject(LOGGER) for the root Pino logger.
 */
export const CONFIG = Symbol.for('SERVIO_CONFIG');
export const LOGGER = Symbol.for('SERVIO_LOGGER');

const configProvider: Provider = {
  provide: CONFIG,
  useFactory: (): AppConfig => loadConfig(),
};

const loggerProvider: Provider = {
  provide: LOGGER,
  useFactory: (config: AppConfig): PinoLogger => buildLogger(config),
  inject: [CONFIG],
};

const servioLoggerProvider: Provider = {
  provide: ServioLogger,
  useFactory: (logger: PinoLogger): ServioLogger => new ServioLogger(logger),
  inject: [LOGGER],
};

/**
 * Root app module: validated config + the shared Pino logger. Import once in
 * AppModule; inject the tokens or ServioLogger anywhere below it.
 */
@Module({
  providers: [configProvider, loggerProvider, servioLoggerProvider],
  exports: [CONFIG, LOGGER, ServioLogger],
})
export class ConfigModule {}
