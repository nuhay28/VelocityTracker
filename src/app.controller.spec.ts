import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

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

    it('should return health payload', () => {
      expect(appController.getHealth()).toEqual({
        status: 'ok',
        service: 'VelocityTrack API',
        routesCount: 0,
        stopsCount: 0,
        terminalsCount: 0,
        activeBuses: 0,
        persistence: {
          enabled: false,
          filePath: null,
        },
        mlSidecar: expect.objectContaining({
          url: expect.any(String),
        }),
      });
    });
  });
});
