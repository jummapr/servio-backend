import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { NotFoundError } from './common/errors';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('demo error contract routes', () => {
    it('validation-error throws a ValidationError', () => {
      expect(() => appController.demoValidation()).toThrow(
        /Invalid input data/,
      );
    });

    it('not-found throws an async NotFoundError', async () => {
      await expect(appController.demoNotFound()).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(appController.demoNotFound()).rejects.toThrow(
        /referenced resource/,
      );
    });
  });
});
