
import {
    defineCheckpointRepositoryContract
} from '../testing/repository-contracts/checkpoint.repository.contract.js';

import {
    FakeCheckpointRepository
} from './fake-checkpoint.repository.js';


defineCheckpointRepositoryContract(
    'FakeCheckpointRepository',
    {
        createRepository: () => new FakeCheckpointRepository()
    }
);
