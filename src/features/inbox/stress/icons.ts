import type { ProjectIconAsset } from "@melonsmasher/noli-contracts";

/**
 * Generated project icons for the stress inbox's eight
 * projects (`p0`…`p7`) and tests: square PNGs at every size a machine
 * generates, with their hashes. Never used outside the development and
 * preview stress route and tests.
 */
export const STRESS_ICONS: Readonly<Record<string, ProjectIconAsset>> = {
  p0: {
    path: ".noli/icon-0.png",
    source_hash: "a297d445c90e83eb29bc3e9cd17b28a8549250c75b3849189d219da97a89d5b1",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAbElEQVR42u3XuQ0AIAwDwMyU/UdgJ+gBgYh5EmRLlMjX8ERkkqSakSWrQQsh0OnyIeJWeRdxu7xBEPAUYN1cx4xAi1GI7Cq2QmIArPkDgIaA+ACeAt6Ebh6jY88xf0QEuBhMXIxmLobTF+N5ASMOXty8WJcdAAAAAElFTkSuQmCC",
    variants: [
      {
        size: 16,
        hash: "cf81cbbf7777dfb39a6bcec341957c4093c4da81ca1d1fe9241f657fb1693941",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAQklEQVR42mNgQANnjIz+48MMuAAhjXgNIlUzhiEUGYBLEh3gNIQYzfgMYSBWMy5DhqMBFAciydE48CmRKpmJkuwMANQbRuNf/JEIAAAAAElFTkSuQmCC",
      },
      {
        size: 18,
        hash: "ddc807307ff586362ccb0ec058d635d0f69d2d5000202142145cc2d33e99741a",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAQklEQVR42mNgQANnjIz+E4MZcAFiDcBrILmGYBhGFYMoNQRuGC4JXIAkgwiBUYMGo0FUi/4BS93Uz7RUK0aoUbABANgN6ccoTFajAAAAAElFTkSuQmCC",
      },
      {
        size: 26,
        hash: "5107382fd765ab3035f88145a00ffa0cfd2ff3c7d98e7048f88bf3f3c1424ed7",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAVklEQVR42mNgwAHOGBn9JwczEAPINZwkS6ltCVbLaGUJhmXDyyJaWwK3jFiFuADVLCIWDA2LSAWjFo1aRLlFwy8f0bUIGlIl+DCuYenWOKFrc4vWDUgAqtgpe1jFnkgAAAAASUVORK5CYII=",
      },
      {
        size: 32,
        hash: "cab1fe5781dac8a07a40ac7205f35b32a70ba3e0eca974ca304de028f22d1159",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAbElEQVR42u3XuQ0AIAwDwMyU/UdgJ+gBgYh5EmRLlMjX8ERkkqSakSWrQQsh0OnyIeJWeRdxu7xBEPAUYN1cx4xAi1GI7Cq2QmIArPkDgIaA+ACeAt6Ebh6jY88xf0QEuBhMXIxmLobTF+N5ASMOXty8WJcdAAAAAElFTkSuQmCC",
      },
      {
        size: 36,
        hash: "ca5885673a087864168061293c1b4eb33171b87c35386461bafd920da91186f3",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAf0lEQVR42u3YsQ3AIAxEUc/E/iNkJ9KlSBRCjLE/wifRotcg7BP5yFFKtTyiiTVCjfOCdMGiMK8oFCga80AlqAWiYC7U6AX3hIB64wL6m6kgbaaARpMgV5BVErQvKF/ZkiDc14H8XJHjB3JA22auzjVoqe2VXzbg6hhkYUWo9E5CawRZfNENgQAAAABJRU5ErkJggg==",
      },
      {
        size: 52,
        hash: "6de184753a6eb03359f27cb38d9f732db08de714da2eb6b52a970b50a24a2e34",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAAAq0lEQVR42u3aQQ6AIAxEUc7E/Y/gnXDnQqNBbLEd/iSu5W2MLVPKy2y1tplPsczsw7sho0KGYFkwXahsmEdUVswtSgqUHXNBAQIEaBykgjlQ3i84JyWoN+FBowkJ+ppQIKuEAFnnV5BXAFmAvAMI0ETMFxQgQBlAfOUANX59AC0xPkgOeJIjuOSSRHKNJbtoZL/N7QMgQNyE01NYqU2yTnlJsl4mWQDMXNHcATqOOOzNw0yFAAAAAElFTkSuQmCC",
      },
      {
        size: 54,
        hash: "2d8495d9afe2145834c39d3682ba43a7e6ccbe89b2840ed1720cdd6a8fd37725",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAAAp0lEQVR42u3asQ3AIBBDUWZi/xGyU9KliRDiAOFzviUGeB0YlzKYq9b7xCmrcwqyDaoKCgOzgIaAWVFdnCUsO6qJs4S5oD44YMAEYG6oFwcscHpJBYtGGjYbSdiqSMFWRwK2K0dhuwMMmABqFgcMGDBgwIBx8wCWBGb7bLF+aFpXA9ZljnX9Zl2Y0t3z48L/GDCWA+w8WOewpfJfwP13iGk/nc0+dn4AtQ87dlVlvNYAAAAASUVORK5CYII=",
      },
      {
        size: 78,
        hash: "692c8c71d97a7cd10398b78f353b77f2686850419e43709d6aa1ea3896b1ee2d",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAAA9UlEQVR42u3cwRGEQAgEQGIy/xAup/Pt7w61gN2eKhLon8JOxEP5HMd3wkRVpgC1AV0V7DXAXcAeBdwV7Rbe7mgpPGAJPFAJPEBJPDgJODBJPCgJOCBJPBjgwIEDZy5wIJJ4EIbD/Rpwf2B1RIyJYB0AYzpaFV6sgFaBFyuAVQCC6wpXldFw1RkJ1yXgdoDrFnDgwLVHewsPHDhw4MCBAwcOHDhwPrnAgdsCzo9McJY11oM7rActpME5unHmVYjmsNApq+Pp1ljO9cF5XeMtFzgDDhw4TRB6R6Bou9GtpNFLhxw0eHoyNbOug6ZAWQN1HZiS+GtOEegTrIKnhoAAAAAASUVORK5CYII=",
      },
    ],
  },
  p1: {
    path: ".noli/icon-1.png",
    source_hash: "0c52a851d95e139b572a80289ad55781ce35bb757ad9c10d12562c4a96c1ea6b",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAfklEQVR42u2XQQ7AIAgEeVP/7G/6p/akh7ZqEWE3xkk8mp1ERRDpcKbjsizRYg00CXmHNyWiwj8losNfElsAKoAKLxKWzRmIwJNQgRohAj1cBf7iIqBlqsAo6wjAj4DiElI8Q4pCRFGKKT6jJXqC3ZLxCMAHE4rRjGI4RYznN48SQs/tSB91AAAAAElFTkSuQmCC",
    variants: [
      {
        size: 16,
        hash: "051f4900fd2d60db27ca0adaa7db41a5ad110e02c32d6ec2a6673f8c6829d509",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAARElEQVR42mNgQANnlhr9x4cZcAFCGvEaRKpmDEMoMoBczXBD8EnCAFkGoAOSDMAF6GcAxV6gSiDSJS1QLylTnJkoyc4AEMhuTw1mihAAAAAASUVORK5CYII=",
      },
      {
        size: 18,
        hash: "321cf354630d995a091b3eb78f4b8829fc12cf51fc677f1550e9bc65702214c8",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAATUlEQVR42mNgQANnlhr9JwYz4ALEGoDXQHINwTCMKgZRagjcMEIKYIAig9ABWQbhAiQZRAjQ3yCqeY2qgU3V6Kd76qZ+pqVaMUKNgg0ALoY3BjHNB0sAAAAASUVORK5CYII=",
      },
      {
        size: 26,
        hash: "8225b021a93c90b39843259985268722ebb03e9fcccc3b49064200ab03c2d87e",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAZ0lEQVR42mNgwAHOLDX6Tw5mIAaQazhJllLbEqyW0coSDMuGl0W0tgRuGakaYICmFqEDmliEC1DVIkKAKhYRCyiyiFQw+C2iW9DRNTHQNXnTNcPStQga9CX4MK5h6dY4oWtzi9YNSAAT09I7FNXqagAAAABJRU5ErkJggg==",
      },
      {
        size: 32,
        hash: "1f0ab850d880dad55bf0ec0dbfdc14d5738cd41b90b114fd6e23008135776b3b",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAfklEQVR42u2XQQ7AIAgEeVP/7G/6p/akh7ZqEWE3xkk8mp1ERRDpcKbjsizRYg00CXmHNyWiwj8losNfElsAKoAKLxKWzRmIwJNQgRohAj1cBf7iIqBlqsAo6wjAj4DiElI8Q4pCRFGKKT6jJXqC3ZLxCMAHE4rRjGI4RYznN48SQs/tSB91AAAAAElFTkSuQmCC",
      },
      {
        size: 36,
        hash: "2253f9b2daa3a8ebdaa9230e25138be73b981a303c95165f1fa3ad387eae8cc5",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAhElEQVR42u3YwQ2AIAxA0c7kzm7jTnrSgwbBCu2n6U+8vwQVqEilbV32no9o6o1Q46wgTTAvTBGFAnljHqgEvYEomAsVEnSGAN1zBZVyAdUyBbVmAvraUJC2IaC/xQfhlgz5UiM/e+SPEbl1IDdX5PEj/okxbx1TgvJuT5+AzDOwIoz0DhKiJUzUkIJEAAAAAElFTkSuQmCC",
      },
      {
        size: 52,
        hash: "9e99e9e6d09481a6baeda2f5773d29ac6b1c1f9fb04bd4ce01f603d79e36d313",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAAAuElEQVR42u3ayw2AIBCEYWqyZ7uxJz3pQYMPBN35mUm4+yUE2WVTephpHOYvV6qZrz++GTIqpAimgrmFUsOcolQxWRQKpI45oAwyyKByEAWzoQwqWGsQoH2kQblIgq4iBbobCdDThAaVJiTobUKBaiUEqHZ+BbXKL6DWMchbrodDAXlsI3+syKsP8nKKLB+QBR6yBEc2SZBtLHdO3d/2c4pBBvklvLs5BeRoDHJ4CTlehhwAVB7RXAD0R9Em33dHiAAAAABJRU5ErkJggg==",
      },
      {
        size: 54,
        hash: "7bca07c57c46c8b5dbb9de76e561a9ddff035586c074c5b4d5239ecef6442088",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAAAvUlEQVR42u3awQ2AIBBEUWqyZ7uxJz3pQUMQAXf3M5NQwEsMwjIpVWZbl91ipd6xggyDegV9BkYBVQGjooo4JCw6KotDwiioB04wwRzAaKgLJ1jjOoOC3YOA5RIaVkpI2NuEgtUmBOxrXMNa4xLWK65gveMCNiqmsNExgf0VwfQpzrx5oLd79A8afaRCH4LR1xb0RRM9GkAPc9DjN/TAVLN7vbjo4U8wNQfU81A7R12qiWp96CImvjobvex8AA8cG6M5qpqkAAAAAElFTkSuQmCC",
      },
      {
        size: 78,
        hash: "39252296aedd398f16fedded5ebe989135c35600c5e959b066f0644f7065cb76",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAABJElEQVR42u3cy20FIRAEwI7JOTsb52SffHhX9sPMUEgkUBLaBZpObho/31+/HWZ2jS5AZUCngj0GeArYrYCnol3COx1tCQ/YAh6oBTxAi3hwFuDALOJBWYADsogHAxw4cODMDzgQi3gQhsH9D3ALaJXxUh2tKl46oFXESxe0anjphFYJL93QquClI1oFvHRF242Xzmg78dIdbRdeJqDtwMsUtLfxMgntTbxMQ3sLLxPR3sDLVLSn8TIZ7Um8TEd7Cg+cpdp8qfo4+B3xA2zLddKWyybfsZKDTEfnJx2du6xxPehCWgRC6EboRsxLsFCUVXganLi+1zWmt1zgwIEDB0MThN4RbTe6lcBp9NIhVwYN3gU0eBfQ1NnqA94DprJbB/qtQH/3JQ86WZOLfgAAAABJRU5ErkJggg==",
      },
    ],
  },
  p2: {
    path: ".noli/icon-2.png",
    source_hash: "0fc97f60a52614fb47bfb7a57a4459b9f4a2e6c6f80a8e9a13f10e86850ad933",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAa0lEQVR42u3XQQrAIAxE0ZypF/SCvZOCq9YiMTQwWfyB7pzyVuKYOWn31Z+fl/W8RbP+4C8gBPLKGYAt4qSYBfggTkuZgBcCgBQQKWQDJgKAHNDFAQAAgB7ATQiAFxGAEsOkxDQrMU4V83wANRG/9lyOj4cAAAAASUVORK5CYII=",
    variants: [
      {
        size: 16,
        hash: "1cf5f95896837db6461924c2d55782830a8720c03c2041eee47a901e523e4936",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAQklEQVR42mNgQAP1Z4z+gzA6gIkz4AIwBYQMwGoQuiQxBqAYQpEB2CSINQBsCMUG/KcQDAcDBj4WBj4lUiUzUZKdAcvx1J8soMfhAAAAAElFTkSuQmCC",
      },
      {
        size: 18,
        hash: "6859f5d4b6135e1c8ded2586e790492c07e0395c6f4f46b164d4927a34adffdb",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAARElEQVR42mNgQAP1Z4z+wzA6QJZjwAWQFRFjEFYDsSkg1iAUw6hiEC5JUgwCGzb4DPpPJTCcDRrG0T/48hpVixFqFGwAydSVns519NgAAAAASUVORK5CYII=",
      },
      {
        size: 26,
        hash: "96b38422ecf62bde2f11b86d41850a4a78c87c7e16434c343febe2b6d7fcefea",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAWklEQVR42mNgwAHqzxj9R8a4ALo6BmIAuiZyLCJoKT4N5FqEYRkhxZRYhGLZ8LKIGIWUWgS2bNQisi36TycwatGoRQiLRjPs4LdotOKjyCK6NU7o2tyidQMSAEdcoro/m4EtAAAAAElFTkSuQmCC",
      },
      {
        size: 32,
        hash: "34ba0a8fe5556abfa6dbfe17379d9b3baae70fc45dab73095a18919d210069a4",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAa0lEQVR42u3XQQrAIAxE0ZypF/SCvZOCq9YiMTQwWfyB7pzyVuKYOWn31Z+fl/W8RbP+4C8gBPLKGYAt4qSYBfggTkuZgBcCgBQQKWQDJgKAHNDFAQAAgB7ATQiAFxGAEsOkxDQrMU4V83wANRG/9lyOj4cAAAAASUVORK5CYII=",
      },
      {
        size: 36,
        hash: "07ea43761399877157835028fcadb8896e3d336314cb68dd9d88f030fc8841ae",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAdklEQVR42u3YSwqAMAyE4ZypF/SC3qmCO6EPUzIQ7T/QZcK3KmTMJjnOUltvlt6craS3LALkwr1ZEgkawjwLokFNVCqQd1gBeqAAjUArgyrQjQIE6HegmiyAAAHaD8RPDQiQGsTV8UkQt72iAZHXMSkLqwyV3gW6+7ADlQaAkwAAAABJRU5ErkJggg==",
      },
      {
        size: 52,
        hash: "cbee08560e7cc2ea075ef62175b34ac8fd171883ed8450b2c2563c3f46a37623",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAAAnElEQVR42u3aQQqAMAxE0ZzJC3pB71TBnaCGtGlC4w90O+HtChkR4+zH1r6edbQ88RxtWQTIBdmzJBJkgo0siAapqNHwDNAryiM4C/SIKgXyCs0E3VCAAAHqB3kGZoMuFCBAgAABWgrUig0gQIAAAQIECNCfQPy2AQECBAhQJojrAyBAgKZewukpzAKVq8aULC+VrJeVLACuXNE8AcSUKhI30AiKAAAAAElFTkSuQmCC",
      },
      {
        size: 54,
        hash: "e191d09578e32cd3d793c4546de27a963e38d7aa7f47cd0f6b6a3c48dcb129dc",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAAAoElEQVR42u3aQQqEMBAEwLxpP+gH/ZML3gRxk3U0yVADuXZTN8EupfGW9bP9eq1Xk1mir6b0DVgY9J+yN2HNwDslPWBVwIiCXrBLXEpYVHhP2CkuJSwyuDfsgAMDGwAWHToCbMeBgYGBgYHNDNuSHhgYGBgYGBgY2H2Yr3swMDAwMLABYf6PgYE9D7PzmBFmSzUjLO2sL/UQM/10dvax8xeMQlkgWKGA4gAAAABJRU5ErkJggg==",
      },
      {
        size: 78,
        hash: "793d95208c4ea81ef884be2950e92f1c17768015231901816828edcd5b9ba5bf",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAABBElEQVR42u3cQQqDMBQEUM/UC/aCvZOF7gRpm/ATM/IGXGd8SyWzbUV5vh57y1OV1nO3q9JadDW46aBVBVeFKwesLrY6XAngqFIJcN14IwulwDXjjS6TBPc33owiaXA/8WaVSIT7igeuA25mgVS4UzxwHXCzD0+GO+CBAwcOHDhwB7grDk6H++CBAwcOHDhw4MCBAwcOHLhhcLt0BRw4cODACThw4MCBE3DgwIEDJ+DArQ/n07l/DuDAgQMHDhw4cODAgQO3GpwrSe5ygQMHDhy49CWIVDi7I6lrN4lwtpWSF73S4Azvpa8WpsAZF73LMuvqcAaU77ZAvRpczAb6VXBV7/sGBaNGa3xoSTAAAAAASUVORK5CYII=",
      },
    ],
  },
  p3: {
    path: ".noli/icon-3.png",
    source_hash: "5d8a47199c60a61e8c2f772dcbe9cf645c0056d31d47ff421d7c6df7c5c7fade",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAsklEQVR42sXXQQ6AMAgEQN7kb/yzf0K9mdhKgd2VxIPpwTlYFsyC2o7dO49ly6/qfrQM8kfJET4oGcI/SoK4X/5AvP50NWJ41ZSI6T2XImYHKsRnp1MgwlbLRiz1eiZiOWxYiFTaMRDpuEUjSnmPRJQHDhSiNfEgEO2Rq4swRDPpIAzVUqsIQwZLBWHoeM0iILN/FQFbPqoIKmAFQQdECOgOmEVQFtFVBHUbjhDpbZm9np9US8bseXUtIwAAAABJRU5ErkJggg==",
    variants: [
      {
        size: 16,
        hash: "d4b058ea64fd0cb5702c259b7c210392a6bb991241b6049cec2ae15d8cfea887",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAYklEQVR42p3T0Q0AIQgD0M7kNrezO+H5Z9BCoYkfmvgSQQCXMT+LFljsT3aZQnakhexNB7ne3EL8QRV5Vr2C0LapSNh3BUk/ToZAKVSEQG0XQ6T/zxB5gBhSmkKP0KmsjvMCqzdKA5/MtyUAAAAASUVORK5CYII=",
      },
      {
        size: 18,
        hash: "9ba80aa83ed5f28b47429ac550f8385baf685ef5f93fa289b25a442f7a6890c4",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAbElEQVR42qXUsRHAIAwDQM3ENtk5Ozmhy5kIJNt3FFB8gWUDqcZ9hXLAKt5SEQrGp1rYvHSw5U9aWH6oYr9dqmC03S62zY2DHQOoYlKSFUweiRMGp8U7DG7wGGZNPMPs1cGw0h7KGN1L1cX2ADEC8r+i4934AAAAAElFTkSuQmCC",
      },
      {
        size: 26,
        hash: "e8fe5d57dd866a331766ede222911d040fc801c4bd9a32e47a38624861b1cf8a",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAkUlEQVR42rXWwRGAQAgDQGqyG3u2J/R+zgheCIEZH95nH0ouZskc1+nMY8j4MywAo/6aMcyDGcHWyyT2+fBTWPh3jWHR4QSW7osa+11MJbZNABUGRY0CgzOti5XCs4OVU5rFqOuAweh7p4pZZwkrmHWjBcVMEZgI1uoHKNYuIigmhzJMUq92mLTLZRjU8dQF8gafS1qrvezE4wAAAABJRU5ErkJggg==",
      },
      {
        size: 32,
        hash: "b6c901b16476edf032f4315bcc618c2d1a3419c74507cd5ff0a142aa2b29688d",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAsklEQVR42sXXQQ6AMAgEQN7kb/yzf0K9mdhKgd2VxIPpwTlYFsyC2o7dO49ly6/qfrQM8kfJET4oGcI/SoK4X/5AvP50NWJ41ZSI6T2XImYHKsRnp1MgwlbLRiz1eiZiOWxYiFTaMRDpuEUjSnmPRJQHDhSiNfEgEO2Rq4swRDPpIAzVUqsIQwZLBWHoeM0iILN/FQFbPqoIKmAFQQdECOgOmEVQFtFVBHUbjhDpbZm9np9US8bseXUtIwAAAABJRU5ErkJggg==",
      },
      {
        size: 36,
        hash: "0c3400e3f637ab5dc93567595fd93a7ca4113bb81fe4cb573d5d06bc48e6eda3",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAxElEQVR42tXYuw2AMAwE0MzENuzMTkYUSAjF+TjnO7BEE5rXJD67lE5tx27Ir0QKjQjj7FEslAuzSklR5pQEdB20io66D9So6q1SotwrLkV5P1So5iOoQHVfZTZqqE0wUcN9i4WaaqQM1HRnz0aFokYmKpx9slBLYSwDtZwO0ShIXEWiYPkZhYIGegQKPmGsolJGnhVU2gwWRaUOhRFU+pQ6i6KMzqMo6iw/gqIvF3ooycbDK9kKxkNJ90Jv1H8WVl9Y6Z38yldZJIW47wAAAABJRU5ErkJggg==",
      },
      {
        size: 52,
        hash: "4ff49a54ac889bdaa060a77ed0bdfb77c725dd89e2e35b4a703796e0c8d907f4",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAABGklEQVR42uXaQQ7CMAwEwLyJ3/Bn/mTEoRJCbWMn9npXWOJS9cCcmqx3jOA8Xk9D/kbmoP98GdK+hhXlhtnJyKLsZuRQ5hgplDlHAvR5EBl61PFAHXX6vVFGXX5AVVG3JwJF1PR4I4mavaCGch1AlVDuE7UKKnRFUECF7zzsqKVLHDNq+VbKitq6ZjOitnMDNlRKEMKESkt2WFCpURUDKj1760aVhImdqLJ0tAtVGvd2oMrzazQKEsgjUbANAwoFXZkgUPAdUDWqZalViWrb0lWhWteOFaj2PWo2imIxnImi2XRnoajW97soyj7CDoq2YLGKom6MrKDoKzBRlESvxzsyRSUvSqp9NUNJVsquUNI9uV/U/xYAlSuabwwUWUvpbDt1AAAAAElFTkSuQmCC",
      },
      {
        size: 54,
        hash: "6bf017d707b70d8676ebee183600b4374e77fc1bf5b37e7a34c23772bfd8abfb",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAABIklEQVR42u3auw3DMAwEUM2UbbJzdmKaGAgMxyQlfu6EEHBjuHmV+bkxnPV4PaXjGdHVBUmDyqdQYW6gXBQ6TgXKTVHjRClKmBiLDieOooEdL7fDfb/cAffzJ8yOu+0umHFqy0SN0z5gxZmaXEacuXtnw7nGEiace95iwU0Nkgy46QkZHbc0+iPjlncaqLiQZQ0iLmwLhYYLXa8h4cL3hii4lIUoAi5t09uNS11hd+LSd/NduJKjQweu7JpSjSs9E1Xiyu9fVbiWw14Fru1imY1rPcVm4tpvzFk4iON5Bg4mFRCNg4o7ROLgchxROMiQyioOOn2zgoOPFc3i4GGzOIowmBdHk3Lz4qgifFYcXTbRiqMMXmo4+mTpGfePzu4Sdn4D1f1A7TIG9RIAAAAASUVORK5CYII=",
      },
      {
        size: 78,
        hash: "7fd66cd6dfdcf5e17dac5a8c3d7e74bf4c45995b1251114e5a9459b552a511fe",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAABnUlEQVR42u3cQYrDUAwD0JxpbtM7z53SVaEdMtDY/t+SJUNXn2zeqmBZx1E0P7+Pk+F3dA0LEAzoVLBlgOfbqOClAc+LMV4AzXgJNOMl0IyXQDNeEk4J79//aZmRxXs9GO8G3N9H432Jd/VovCCc8RJwxkvAGS8BZ7wLuDsfGO8N7+4HxgvCGS8BZ7wEnDpeegmjileyvVLEK1v7qeGV7kuV8MoXzSp4Szb0CnjLog3T8ZZmQibjLQ/TTMXbkkKaiLctvjUNb2vubRLe9sDgFLyWpOUEvLaIKjtea7aXGa89FM2KB5EmZ8SDieGz4UHdLzDhwR1+sOBBXsww4MGeGqHjQd9oIePBH7eh4lFcBSLi0ZxTouFR3aEi4dEd8KLgUV4+I+DRnox341Hf2nfi0ZcUdOGNaHfowBtTi7Ebb1SfyE68cUUsu/BGttisxhtd/7MSb3xv0io8icKpFXgyTV3VeFIVZ5V4cv1wFXiyxXpZPOlWwujI1zlG8dyFGcBzkWgAzy2sATxX2Abw3P8bwHOBckUroQEbwFwS/zlPXFXKO+FR4n4AAAAASUVORK5CYII=",
      },
    ],
  },
  p4: {
    path: ".noli/icon-4.png",
    source_hash: "fe4165dc566edda7da45147da4d43a694ffe0814cccf052262ace4d23894d910",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAa0lEQVR42u3XSw4AEAwE0J7J/W/AndgjREcpmUksZd7GpyKThJgysmQ1aCEEsi4fIk6VdxGnyxsEAVcB2s111Ai0GIXIrmIt5A2ANn8A0BDwPoCngDehm8fI7Dnmj4gAF4OJi9HMxXB6YzwvonIeBpE7kUsAAAAASUVORK5CYII=",
    variants: [
      {
        size: 16,
        hash: "623efb93dc5d2e0af0cdc3eb7a735c3d309800fefda49c1ab639f9d33f108272",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAQklEQVR42mNgQANGp8/8x4cZcAFCGvEaRKpmDEMoMgCXJDrAaQgxmvEZwkCsZlyGDEcDKA5EkqNx4FMiVTITJdkZABMwra8to+KBAAAAAElFTkSuQmCC",
      },
      {
        size: 18,
        hash: "4102cd9daeed0ba27f995f243192e17d42a9b183a625d19958a35fb1d4fe3df7",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAQklEQVR42mNgQANGp8/8JwYz4ALEGoDXQHINwTCMKgZRagjcMFwSuABJBhECowYNRoOoFv0Dlrqpn2mpVoxQo2ADAPQ2dH6jC73qAAAAAElFTkSuQmCC",
      },
      {
        size: 26,
        hash: "a91ffd10bd4ef291e5e19f4ae82056c531f36e15d5521db751057fe8775d91e5",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAVklEQVR42mNgwAGMTp/5Tw5mIAaQazhJllLbEqyW0coSDMuGl0W0tgRuGbEKcQGqWUQsGBoWkQpGLRq1iHKLhl8+omsRNKRK8GFcw9KtcULX5hatG5AA5AVR+hfgZJsAAAAASUVORK5CYII=",
      },
      {
        size: 32,
        hash: "7e8eead998af86cb31b60c9146be013e8671b49036ef9b7a21ef763e250606af",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAa0lEQVR42u3XSw4AEAwE0J7J/W/AndgjREcpmUksZd7GpyKThJgysmQ1aCEEsi4fIk6VdxGnyxsEAVcB2s111Ai0GIXIrmIt5A2ANn8A0BDwPoCngDehm8fI7Dnmj4gAF4OJi9HMxXB6YzwvonIeBpE7kUsAAAAASUVORK5CYII=",
      },
      {
        size: 36,
        hash: "3be28e4d6261c98dbe4ded1171f5bf8a4b89597b3c2efc12a8d85e49701aea74",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAgElEQVR42u3YQQ6AIAxE0Z7J+99A7qQ7FxoUS2k/oZOwJW9DaEfkI9teDssjmlgj1DgvSBMsClNFoUDRmAcqQW8gCuZC9V5wTwioNS6gvxkK0mYIqDcJcgVZJUHrgvKVTQnCfR3IzxU5fiAHtGXm6lyDptpe+WUDro5BFlaESu8EZxI/05yexrUAAAAASUVORK5CYII=",
      },
      {
        size: 52,
        hash: "9c1bb496ba04ac8945800cf6ec4fe4818bc5d2f4d7de34bac28376ed1956d76f",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAAAq0lEQVR42u3asQ2AMAxE0czE/hvATqGjAIFCsIN9+SdRk9cg7FwpL7OsWx35FMuMPrwbMiqkC5YF04TKhnlEZcXcoqRA2TEXFCBAgPpBKpgD5f2Cc1KCWhMe1JuQoK8JBbJKCJB1fgV5BZAFyDuAAA3EfEEBApQBxFcOUOXXB9AU44PkgCc5gksuSSTXWLKLRvbb3D4AAsRNOD2Fmdok85SXJOtlkgXAzBXNHYLL/sQE+lTGAAAAAElFTkSuQmCC",
      },
      {
        size: 54,
        hash: "371d310f701c50730bf72d3fe15437a399246d79575a16c435357bfe2d5687c2",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAAAp0lEQVR42u3ayQ2AMBBD0dRE/x1AT3DjEqEom8ZjvqUU8G6J41I6c5zXHXHK6kRBtkFVQcPALKAuYFZUE2cJy476xFnCXFAVDhgwAZgb6sUBGzitpIKNRho2G0nYqkjBVkcCtiuhsN0BBkwANYsDBgwYMGDAuHkASwKzfbZYPzStqwHrMse6frMuTOnu+XHhfwwYywF2Hqxz2FL5L+D+O8S0n85mHzs/28lZ0S8QtTwAAAAASUVORK5CYII=",
      },
      {
        size: 78,
        hash: "10546639917027dcca6dcc6048ddd88310d1e222f11f7cde031823351e3e0672",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAAA9klEQVR42u3csRHDQAgEQGpS/x3YPcmxMhtLA/zvzdDAZhL8RdyU4/U+J0xUZQpQG9BVwR4D3AXsVsBd0f7C2x0thQcsgQcqgQcoiQcnAQcmiQclAQckiQcDHDhw4MwFDkQSD8JwuG8D7gesjogxEawDYExHq8KLFdAq8GIFsApAcF3hqjIarjoj4boE3A5w3QIOHLj2aE/hgQMHDhw4cODAgQMHzicXOHBbwPmRCc6yxnpwh/WghTQ4RzfOvArRHBY6ZXU83RrLuT44r2u85QJnwIEDpwlC7wgUbTe6lTR66ZCDBk9PpmbWddAUKGugrgNTEn/NB3Emyk7+TLXAAAAAAElFTkSuQmCC",
      },
    ],
  },
  p5: {
    path: ".noli/icon-5.png",
    source_hash: "e455c32c71519f3038d5c81daf853361f5dfb233887a60920ea50f5fff6665cd",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAfklEQVR42u2XQQ7AIAgEeVN/45/7p/akh7ZqEWE3xkk8mp1ERRDpcKTzsizRYg00CXmHNyWiwj8losNfElsAKoAKLxKWzRmIwJNQgRohAj1cBf7iIqBlqsAo6wjAj4DiElI8Q4pCRFGKKT6jJXqC3ZLxCMAHE4rRjGI4RYznN96NTPB0cHHMAAAAAElFTkSuQmCC",
    variants: [
      {
        size: 16,
        hash: "ed78a9639667ed754e78ea843602d27846041d398e63e837a7d839d7e8fe70c9",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAARElEQVR42mNgQANGkWf+48MMuAAhjXgNIlUzhiEUGUCuZrgh+CRhgCwD0AFJBuAC9DOAYi9QJRDpkhaol5QpzkyUZGcAYFIy74TQvrYAAAAASUVORK5CYII=",
      },
      {
        size: 18,
        hash: "9b0c0c2dc1b3297135e788841cf6957ac01e218a87556dbc5a9054a8f2ef47a5",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAATUlEQVR42mNgQANGkWf+E4MZcAFiDcBrILmGYBhGFYMoNQRuGCEFMECRQeiALINwAZIMIgTobxDVvEbVwKZq9NM9dVM/01KtGKFGwQYAzsDsJ1cM+HoAAAAASUVORK5CYII=",
      },
      {
        size: 26,
        hash: "92d09a56f4e94b68f0dc89676291143f4a8b1e07807c0dba6a044b65512b295f",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAZ0lEQVR42mNgwAGMIs/8JwczEAPINZwkS6ltCVbLaGUJhmXDyyJaWwK3jFQNMEBTi9ABTSzCBahqESFAFYuIBRRZRCoY/BbRLejomhjomrzpmmHpWgQN+hJ8GNewdGuc0LW5ResGJACX1zMbsnV39AAAAABJRU5ErkJggg==",
      },
      {
        size: 32,
        hash: "9c5e48b41e8332bcdd65b71ad4616a84aaf9520a336cf373bc58de65ce8864f0",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAfklEQVR42u2XQQ7AIAgEeVN/45/7p/akh7ZqEWE3xkk8mp1ERRDpcKTzsizRYg00CXmHNyWiwj8losNfElsAKoAKLxKWzRmIwJNQgRohAj1cBf7iIqBlqsAo6wjAj4DiElI8Q4pCRFGKKT6jJXqC3ZLxCMAHE4rRjGI4RYznN96NTPB0cHHMAAAAAElFTkSuQmCC",
      },
      {
        size: 36,
        hash: "14af485f3fb5bebd473713c2818ce4f34333661319180123f4e6c61ad50ffa68",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAhElEQVR42u3YwQ2AIAxA0c7kNu7sTnrSgwbBCu2n6U+8vwQVqEilZd32no9o6o1Q46wgTTAvTBGFAnljHqgEvYEomAsVEnSGAN1zBZVyAdUyBbVmAvraUJC2IaC/xQfhlgz5UiM/e+SPEbl1IDdX5PEj/okxbx1TgvJuT5+AzDOwIoz0Dmc56n7iJdd3AAAAAElFTkSuQmCC",
      },
      {
        size: 52,
        hash: "934fd6ae25a917f66cfb793fd473ffa61e41a0413b1fceae7372b27790c4d80c",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAAAuElEQVR42u3ayw2AIBCEYWqyG3u2Jz3pQYMPBN35mUm4+yUE2WVTephhnOYvV6qZrz++GTIqpAimgrmFUsOcolQxWRQKpI45oAwyyKByEAWzoQwqWGsQoH2kQblIgq4iBbobCdDThAaVJiTobUKBaiUEqHZ+BbXKL6DWMchbrodDAXlsI3+syKsP8nKKLB+QBR6yBEc2SZBtLHdO3d/2c4pBBvklvLs5BeRoDHJ4CTlehhwAVB7RXACyVzpoQPx1RAAAAABJRU5ErkJggg==",
      },
      {
        size: 54,
        hash: "5bf683845a04aa00f1f1db774b19351dafc89891a6936abbeab5c1dc786ec724",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAAAvUlEQVR42u3awQ2AIBBEUWqyG3u2Jz3pQUMQAXf3M5NQwEsMwjIpVWZZt91ipd6xggyDegV9BkYBVQGjooo4JCw6KotDwiioB04wwRzAaKgLJ1jjOoOC3YOA5RIaVkpI2NuEgtUmBOxrXMNa4xLWK65gveMCNiqmsNExgf0VwfQpzrx5oLd79A8afaRCH4LR1xb0RRM9GkAPc9DjN/TAVLN7vbjo4U8wNQfU81A7R12qiWp96CImvjobvex8ABjMWhb0LXnYAAAAAElFTkSuQmCC",
      },
      {
        size: 78,
        hash: "0128bd0c7ec9138d092926d694f0ed4900c2710c03d632ad1c7fe71e6a01ee12",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAABJElEQVR42u3cy20FIRAEwI7J2Thn52SffHhX9sPMUEgkUBLaBZpObhpf3z+/HWZ2jS5AZUCngj0GeArYrYCnol3COx1tCQ/YAh6oBTxAi3hwFuDALOJBWYADsogHAxw4cODMDzgQi3gQhsH9D3ALaJXxUh2tKl46oFXESxe0anjphFYJL93QquClI1oFvHRF242Xzmg78dIdbRdeJqDtwMsUtLfxMgntTbxMQ3sLLxPR3sDLVLSn8TIZ7Um8TEd7Cg+cpdp8qfo4+B3xA2zLddKWyybfsZKDTEfnJx2du6xxPehCWgRC6EboRsxLsFCUVXganLi+1zWmt1zgwIEDB0MThN4RbTe6lcBp9NIhVwYN3gU0eBfQ1NnqA94DprJbB/qtQH9QqEhw+5I87AAAAABJRU5ErkJggg==",
      },
    ],
  },
  p6: {
    path: ".noli/icon-6.png",
    source_hash: "0c55fb3750ec9878a1586332e471b51dac58493f6183aaaad057e9fb7814a7bb",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAa0lEQVR42u3XQQrAIAxE0ZypF/SCvZOCq9YiMTQwWfyB7pzyVuKYOWnX3Z+fl/W8RbP+4C8gBPLKGYAt4qSYBfggTkuZgBcCgBQQKWQDJgKAHNDFAQAAgB7ATQiAFxGAEsOkxDQrMU4V83wADQq/9plefJYAAAAASUVORK5CYII=",
    variants: [
      {
        size: 16,
        hash: "a315a4b3d88957bb084cca4e666e8242c771a704c4d52e32604e294275c6698e",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAQklEQVR42mNgQAP1Rmf+gzA6gIkz4AIwBYQMwGoQuiQxBqAYQpEB2CSINQBsCMUG/KcQDAcDBj4WBj4lUiUzUZKdAYiR1J/AQBxgAAAAAElFTkSuQmCC",
      },
      {
        size: 18,
        hash: "22283c855e8ffabb8bbe508fd2f34f828ac9b27470daf372441b9981f6011691",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAARElEQVR42mNgQAP1Rmf+wzA6QJZjwAWQFRFjEFYDsSkg1iAUw6hiEC5JUgwCGzb4DPpPJTCcDRrG0T/48hpVixFqFGwAZyyVnvtx+b8AAAAASUVORK5CYII=",
      },
      {
        size: 26,
        hash: "6dfb34a2b6d04079c31f14e2829f05fc6673bb8f3cd7d057e9a0f93c057f68be",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAWklEQVR42mNgwAHqjc78R8a4ALo6BmIAuiZyLCJoKT4N5FqEYRkhxZRYhGLZ8LKIGIWUWgS2bNQisi36TycwatGoRQiLRjPs4LdotOKjyCK6NU7o2tyidQMSAHhdoroSNeGQAAAAAElFTkSuQmCC",
      },
      {
        size: 32,
        hash: "71b0f0f3fb40e980316aa588c037b3ec9087a1757c970ed07a3edef1987d7a5d",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAa0lEQVR42u3XQQrAIAxE0ZypF/SCvZOCq9YiMTQwWfyB7pzyVuKYOWnX3Z+fl/W8RbP+4C8gBPLKGYAt4qSYBfggTkuZgBcCgBQQKWQDJgKAHNDFAQAAgB7ATQiAFxGAEsOkxDQrMU4V83wADQq/9plefJYAAAAASUVORK5CYII=",
      },
      {
        size: 36,
        hash: "db1f87498e9f357ebe7d74a8963288b352e70eecec1d2158b52e827386800543",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAdklEQVR42u3YSwqAMAyE4ZypF/SC3qmCO6EPUzIQ7T/QZcK3KmTMJjnKWVtvlt6craS3LALkwr1ZEgkawjwLokFNVCqQd1gBeqAAjUArgyrQjQIE6HegmiyAAAHaD8RPDQiQGsTV8UkQt72iAZHXMSkLqwyV3gUapLADQkYrAgAAAABJRU5ErkJggg==",
      },
      {
        size: 52,
        hash: "677d356a9769a4fef97f687b15e0b571f4d10994c8a428e61ae9d49cc169f109",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAAAnElEQVR42u3aQQqAMAxE0ZzJC3pB71TBnaCGtGlC4w90O+HtChkR4+zb0b6edbQ88RxtWQTIBdmzJBJkgo0siAapqNHwDNAryiM4C/SIKgXyCs0E3VCAAAHqB3kGZoMuFCBAgAABWgrUig0gQIAAAQIECNCfQPy2AQECBAhQJojrAyBAgKZewukpzAKVq8aULC+VrJeVLACuXNE8AWInKhKKbb7kAAAAAElFTkSuQmCC",
      },
      {
        size: 54,
        hash: "e3abec8b6b9861b9e951ca9b827eb9ff3713dc882f38e6af74abe1b585144f87",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAAAoElEQVR42u3aQQqEMBAEwLxpP+gH/ZML3gRxk3U0yVADuXZTN8EupfGWz7r9eq1Xk1mir6b0DVgY9J+yN2HNwDslPWBVwIiCXrBLXEpYVHhP2CkuJSwyuDfsgAMDGwAWHToCbMeBgYGBgYHNDNuSHhgYGBgYGBgY2H2Yr3swMDAwMLABYf6PgYE9D7PzmBFmSzUjLO2sL/UQM/10dvax8xfQvlkgrevOnAAAAABJRU5ErkJggg==",
      },
      {
        size: 78,
        hash: "8214614b165f2fa4558f0feb16b6449d97c009d53f562ca256fa1d0bcaa1bb43",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAABBElEQVR42u3cQQqDMBQEUM/UC/aCvZOF7gRpm/ATM/IGXGd8SyWzbUV5Pl57y1OV1nO3q9JadDW46aBVBVeFKwesLrY6XAngqFIJcN14IwulwDXjjS6TBPc33owiaXA/8WaVSIT7igeuA25mgVS4UzxwHXCzD0+GO+CBAwcOHDhwB7grDk6H++CBAwcOHDhw4MCBAwcOHLhhcLt0BRw4cODACThw4MCBE3DgwIEDJ+DArQ/n07l/DuDAgQMHDhw4cODAgQO3GpwrSe5ygQMHDhy49CWIVDi7I6lrN4lwtpWSF73S4Azvpa8WpsAZF73LMuvqcAaU77ZAvRpczAb6VXBV7/sGXntGa0poNEMAAAAASUVORK5CYII=",
      },
    ],
  },
  p7: {
    path: ".noli/icon-7.png",
    source_hash: "91dc2d7b17253c4292f2d0b3c76b96f16043730d94d43c75a23bdecf1595da72",
    data_url:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAsklEQVR42sXXQQ6AMAgEQN7kn/2Nf0K9mdhKgd2VxIPpwTlYFsyCOrbdO49ly6/qfrQM8kfJET4oGcI/SoK4X/5AvP50NWJ41ZSI6T2XImYHKsRnp1MgwlbLRiz1eiZiOWxYiFTaMRDpuEUjSnmPRJQHDhSiNfEgEO2Rq4swRDPpIAzVUqsIQwZLBWHoeM0iILN/FQFbPqoIKmAFQQdECOgOmEVQFtFVBHUbjhDpbZm9np/RRabTOm2XbgAAAABJRU5ErkJggg==",
    variants: [
      {
        size: 16,
        hash: "22c855647efc382a4f4f53d9f90acdb1842c0da4f448056dc35a2380b9177db3",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAYklEQVR42p3T0Q0AIQgD0M7kzreNO+H5Z9BCoYkfmvgSQQCXOT6LFljsT3aZQnakhexNB7ne3EL8QRV5Vr2C0LapSNh3BUk/ToZAKVSEQG0XQ6T/zxB5gBhSmkKP0KmsjvMCL96BOy/1H00AAAAASUVORK5CYII=",
      },
      {
        size: 18,
        hash: "e047c0386a064804c61a9f7f25a52823206f58bb8c4b07e413956f069d952ef6",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAbElEQVR42qXUsRHAIAwDQM3EztkmOzmhy5kIJNt3FFB8gWUDqe5xhXLAKt5SEQrGp1rYvHSw5U9aWH6oYr9dqmC03S62zY2DHQOoYlKSFUweiRMGp8U7DG7wGGZNPMPs1cGw0h7KGN1L1cX2AKAVPG7Kxy68AAAAAElFTkSuQmCC",
      },
      {
        size: 26,
        hash: "3cc4ec6bd010025e9a874d42f09110527a4d8da9cceb554fa8e5954facd024db",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABoAAAAaCAYAAACpSkzOAAAAkUlEQVR42rXWwRGAQAgDQGqyZ7uxJ/R+zgheCIEZH95nH0ouZslcx+nMY8j4MywAo/6aMcyDGcHWyyT2+fBTWPh3jWHR4QSW7osa+11MJbZNABUGRY0CgzOti5XCs4OVU5rFqOuAweh7p4pZZwkrmHWjBcVMEZgI1uoHKNYuIigmhzJMUq92mLTLZRjU8dQF8gYu3/KryOFGBgAAAABJRU5ErkJggg==",
      },
      {
        size: 32,
        hash: "dbd98e807dfb91d8471a8def4f16b73b2649e336672d0d7b6f53c959888332e9",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAsklEQVR42sXXQQ6AMAgEQN7kn/2Nf0K9mdhKgd2VxIPpwTlYFsyCOrbdO49ly6/qfrQM8kfJET4oGcI/SoK4X/5AvP50NWJ41ZSI6T2XImYHKsRnp1MgwlbLRiz1eiZiOWxYiFTaMRDpuEUjSnmPRJQHDhSiNfEgEO2Rq4swRDPpIAzVUqsIQwZLBWHoeM0iILN/FQFbPqoIKmAFQQdECOgOmEVQFtFVBHUbjhDpbZm9np/RRabTOm2XbgAAAABJRU5ErkJggg==",
      },
      {
        size: 36,
        hash: "c12ac04d8b3ef2aee8b0404c5c73dc9db0a3ae99bd7f3a2d36cdebd7c9676ec9",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAAxElEQVR42tXYuw2AMAwE0MzEzmzDTkYUSAjF+TjnO7BEE5rXJD67lE4d227Ir0QKjQjj7FEslAuzSklR5pQEdB20io66D9So6q1SotwrLkV5P1So5iOoQHVfZTZqqE0wUcN9i4WaaqQM1HRnz0aFokYmKpx9slBLYSwDtZwO0ShIXEWiYPkZhYIGegQKPmGsolJGnhVU2gwWRaUOhRFU+pQ6i6KMzqMo6iw/gqIvF3ooycbDK9kKxkNJ90Jv1H8WVl9Y6Z0CXn6Au3emhQAAAABJRU5ErkJggg==",
      },
      {
        size: 52,
        hash: "8d2c16b2e10902de6d0c0004f3f6a5200878aa6b3344dd36a19916d05a19ee88",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADQAAAA0CAYAAADFeBvrAAABGklEQVR42uXaQQ7CMAwEwLyJP/Mb/mTEoRJCbWMn9npXWOJS9cCcmqx3jOC8Hk9D/kbmoP98GdK+hhXlhtnJyKLsZuRQ5hgplDlHAvR5EBl61PFAHXX6vVFGXX5AVVG3JwJF1PR4I4mavaCGch1AlVDuE7UKKnRFUECF7zzsqKVLHDNq+VbKitq6ZjOitnMDNlRKEMKESkt2WFCpURUDKj1760aVhImdqLJ0tAtVGvd2oMrzazQKEsgjUbANAwoFXZkgUPAdUDWqZalViWrb0lWhWteOFaj2PWo2imIxnImi2XRnoajW97soyj7CDoq2YLGKom6MrKDoKzBRlESvxzsyRSUvSqp9NUNJVsquUNI9uV/U/xYAlSuab20NvGE0243HAAAAAElFTkSuQmCC",
      },
      {
        size: 54,
        hash: "112af153411d3aa22f7c7a2f6e2aa08e2babb9f15374182a989bc381ccd47fc3",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADYAAAA2CAYAAACMRWrdAAABIklEQVR42u3auw3DMAwEUM2UnbNNdmKaGAgMxyQlfu6EEHBjuHmV+bkxnPV6PKXjGdHVBUmDyqdQYW6gXBQ6TgXKTVHjRClKmBiLDieOooEdL7fDfb/cAffzJ8yOu+0umHFqy0SN0z5gxZmaXEacuXtnw7nGEiace95iwU0Nkgy46QkZHbc0+iPjlncaqLiQZQ0iLmwLhYYLXa8h4cL3hii4lIUoAi5t09uNS11hd+LSd/NduJKjQweu7JpSjSs9E1Xiyu9fVbiWw14Fru1imY1rPcVm4tpvzFk4iON5Bg4mFRCNg4o7ROLgchxROMiQyioOOn2zgoOPFc3i4GGzOIowmBdHk3Lz4qgifFYcXTbRiqMMXmo4+mTpGfePzu4Sdn4Dwz3Y21VsN7AAAAAASUVORK5CYII=",
      },
      {
        size: 78,
        hash: "2561a1a602567d07e4f81b6662ee2ac4a7d80bb3ac6f3bb4e998966cb2af6fbc",
        data_url:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAE4AAABOCAYAAACOqiAdAAABnUlEQVR42u3cQYrDUAwD0Jxp7tzbzJ3SVaEdMtDY/t+SJUNXn2zeqmBZx1E0vz+Pk+F3dA0LEAzoVLBlgOfbqOClAc+LMV4AzXgJNOMl0IyXQDNeEk4J79//aZmRxXs9GO8G3N9H432Jd/VovCCc8RJwxkvAGS8BZ7wLuDsfGO8N7+4HxgvCGS8BZ7wEnDpeegmjileyvVLEK1v7qeGV7kuV8MoXzSp4Szb0CnjLog3T8ZZmQibjLQ/TTMXbkkKaiLctvjUNb2vubRLe9sDgFLyWpOUEvLaIKjtea7aXGa89FM2KB5EmZ8SDieGz4UHdLzDhwR1+sOBBXsww4MGeGqHjQd9oIePBH7eh4lFcBSLi0ZxTouFR3aEi4dEd8KLgUV4+I+DRnox341Hf2nfi0ZcUdOGNaHfowBtTi7Ebb1SfyE68cUUsu/BGttisxhtd/7MSb3xv0io8icKpFXgyTV3VeFIVZ5V4cv1wFXiyxXpZPOlWwujI1zlG8dyFGcBzkWgAzy2sATxX2Abw3P8bwHOBckUroQEbwFwS/zlP1l1LjdrXO3cAAAAASUVORK5CYII=",
      },
    ],
  },
};
