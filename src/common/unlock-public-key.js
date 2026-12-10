/**
 * 激活码公钥（公钥可公开，私钥绝不进包）
 *
 * 生成密钥对（管理员本地执行一次）：
 *   openssl ecparam -name prime256v1 -genkey -noout -out private.pem
 * 用 tools/gen-activation-code.js 签发时会输出 publicKey（Base64URL 的 65 字节未压缩点），
 * 把该值填入下方 PUBLIC_KEY_B64URL，重新发版即可。
 * 联机版：同一公钥的 PEM 配到云函数环境变量 UNLOCK_PUBLIC_KEY（云函数用它验签）。
 *
 * 当前是合法格式的联调占位公钥（65 字节未压缩点，对应私钥仅本地测试用、不随包发布）。
 * ★上线前必须用真实密钥对替换本值 + 把公钥 PEM 配到云函数环境变量 UNLOCK_PUBLIC_KEY。
 * 未替换前，真实激活码验不过（fail-safe 拒绝），但试用期 / 云端关闸仍按设计直通，不阻塞联调。
 */
module.exports = {
  PUBLIC_KEY_B64URL: 'BOHoitvjdsLU1M_xsLwgkf2_EYSjjNZIzvfbiYg35NtfA_EbH6wKuuGk5eRsB3eqabpV0jtu2dyrBOJictLwXKw'
};
