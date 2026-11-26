// 知识库模块的对外出口（docs/201 §18）。
//
// 约定：外部只能从这里进，不直接 import 模块内的文件。
// 模块内部可以 import 共享层（@/components/ui、@/hooks、@/api/client 等），
// 但不得反向依赖 @/pages/* 或 components/<其他域>/*。
export { KnowledgePage } from './KnowledgePage';
