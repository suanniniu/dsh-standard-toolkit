// 自动生成 by migrate-dsh-toolkit（standard-toolkit）；来源 dsh-tool-kit/dsh-tool-calculator
// 可手工编辑，重启 runtime 后重新扫描入库。
import { apply } from '../../vendor/dsh-toolkit/dsh-tool-calculator/index.js'
const __captured = []
const __fakeCtx = { tools: { register(def) { __captured.push(def); return () => {} } } }
await apply(__fakeCtx)
export default __captured[0]
