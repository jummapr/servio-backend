import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';
import { NotFoundError, ValidationError } from './common/errors';
import { handleAsync } from './common/async.wrapper';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /**
   * Temporary demonstration routes: exercise the global error contract
   * (AppError → filter → {error:{code,...}} JSON). Replaced by real module
   * endpoints as features land. `handleAsync` keeps async rejections flowing
   * into the global filter.
   */
  @Get('demo/validation-error')
  demoValidation(): never {
    throw new ValidationError('Invalid input data', [
      { field: 'amount_paisa', message: 'must be a positive integer' },
    ]);
  }

  @Get('demo/not-found')
  demoNotFound(): Promise<unknown> {
    return handleAsync(() =>
      Promise.reject(new NotFoundError('referenced resource is missing')),
    )();
  }
}
