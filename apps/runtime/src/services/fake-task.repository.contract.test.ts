
import {
    defineTaskRepositoryContract
} from '../testing/repository-contracts/task.repository.contract.js';

import {
    FakeTaskRepository
} from './fake-task.repository.js';


defineTaskRepositoryContract(
    'FakeTaskRepository',
    () => new FakeTaskRepository()
);
