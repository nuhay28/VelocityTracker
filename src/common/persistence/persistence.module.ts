import { Global, Module } from '@nestjs/common';
import { StateStoreService } from './state-store.service.js';

@Global()
@Module({
  providers: [StateStoreService],
  exports: [StateStoreService],
})
export class PersistenceModule {}
